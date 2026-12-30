import {
  authenticationToken,
  type AuthEnv,
} from '@nocobase/app-plugin-authentication';
import {
  authorizationToken,
  type AuthorizationEnv,
} from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import { getRequestTranslator } from '@nocobase/i18n/server';
import {
  ApiError,
  apiErrorResponse,
  apiValidator,
  getRequestId,
  defineApiRoutes,
  describeRoute,
  executeIdempotentMutation,
  repositoryIdempotencyToken,
  resolver,
  type AppApiRouteContribution,
} from '@nocobase/app-server/router';
import { Hono, type Context } from 'hono';
import { databaseManagerToken, type DatabaseConnection, type RepositoryPolicy } from '@nocobase/db';
import { z } from 'zod';
import type { Knex } from 'knex';
import { Readable } from 'node:stream';

import {
  docFilesToken,
  type DocFileRecord,
  type DocFiles,
} from '../providers/doc-files.js';
import {
  ProcessDocumentRuleError,
  processDocumentsToken,
  type ProcessDocumentsService,
} from '../providers/process-documents.js';
import {
  CreateProcessDocumentBody,
  CreateProcessDocumentChangeBody,
  ListProcessDocumentChangesQuery,
  ListProcessDocumentsQuery,
  ProcessDocumentIdParam,
} from './process-document-schemas.js';

type DocContext = Context<AuthEnv & AuthorizationEnv>;
type DocAction = 'view' | 'maintain' | 'download';

const DOMAIN = 'processDocuments';

const objectResponse = (
  schema: Parameters<typeof resolver>[0],
  description: string,
) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});

const errorResponses = {
  '400': apiErrorResponse(400),
  '401': apiErrorResponse(401),
  '403': apiErrorResponse(403),
  '404': apiErrorResponse(404),
  '409': apiErrorResponse(409),
  '413': apiErrorResponse(413),
  '415': apiErrorResponse(415),
  '422': { description: 'The body or bound file is invalid.' },
  '500': apiErrorResponse(500),
} as const;

const processDocumentSchema = z.object({
  id: z.string(),
  itemId: z.string(),
  docKey: z.string(),
  category: z.string(),
  name: z.string(),
  version: z.number(),
  description: z.string().nullable(),
  status: z.string(),
  item: z.object({ itemId: z.string(), code: z.string(), name: z.string() }),
  uploader: z.object({ userId: z.string(), name: z.string() }),
  createdAt: z.string(),
});
const changeSchema = z.object({
  id: z.string(),
  processDocumentId: z.string(),
  fromVersion: z.number().nullable(),
  toVersion: z.number(),
  reason: z.string(),
  actor: z.object({ userId: z.string(), name: z.string() }),
  at: z.string(),
  recipients: z.array(z.object({ userId: z.string(), name: z.string() })),
  notificationsSent: z.number(),
});
/** 近期变更只回这些列；没有文件、下载地址与人员明细。 */
const changeListItemSchema = z.object({
  id: z.string(),
  documentId: z.string(),
  docKey: z.string(),
  version: z.number(),
  category: z.string(),
  name: z.string(),
  reason: z.string(),
  recipients: z.array(z.object({ userId: z.string(), name: z.string() })),
  uploader: z.object({ userId: z.string(), name: z.string() }),
  item: z.object({ itemId: z.string(), code: z.string(), name: z.string() }),
  createdAt: z.string(),
});

function forbidden(reason = 'PROCESS_DOC_FORBIDDEN'): ApiError {
  return new ApiError({
    status: 'PERMISSION_DENIED',
    reason,
    domain: DOMAIN,
    message: 'You do not have permission to access process documents.',
  });
}

/** 写请求必须带 Origin：cookie 会话的写不接受跨站触发。 */
function requireOrigin(context: DocContext): void {
  const origin = context.req.header('origin');
  if (origin === undefined || origin.trim().length === 0) {
    throw new ApiError({
      status: 'PERMISSION_DENIED',
      reason: 'INVALID_CSRF_ORIGIN',
      domain: DOMAIN,
      message: 'The request origin is not trusted for a cookie-authenticated write.',
    });
  }
}

async function authorize(
  context: DocContext,
  action: DocAction,
): Promise<void> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'processDocuments' },
    action,
  });
  if (decision.effect === 'deny') throw forbidden();
}

/** 物料侧动作：没有 items.view 一律按 ITEM_FORBIDDEN 拒绝，响应不带任何内容。 */
async function itemPolicy(context: DocContext): Promise<RepositoryPolicy | undefined> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'items' },
    action: 'view',
  });
  if (decision.effect === 'deny') throw forbidden('ITEM_FORBIDDEN');
  return decision.conditions?.database?.['items'];
}

/**
 * 只有真正带读策略时才用它收窄；现网 items.view 的授权是业务动作级（不带数据库策略），
 * 决策里的 read:false 表示「没有数据库列策略」，不是「禁止按 id 确认物料存在」。
 */
function usablePolicy(
  policy: RepositoryPolicy | undefined,
): policy is RepositoryPolicy {
  return policy !== undefined && policy.read !== false;
}

async function assertItemVisible(
  connection: DatabaseConnection,
  policy: RepositoryPolicy | undefined,
  itemId: string,
): Promise<void> {
  if (!usablePolicy(policy)) return;
  const found = await connection
    .repository<{ id: string }>('items')
    .withPolicy(policy)
    .findOne({ filter: { id: itemId } });
  if (found === undefined) throw forbidden('ITEM_FORBIDDEN');
}

/** 列表按物料记录范围收窄；undefined 表示不受范围限制（root）。 */
async function visibleItemIds(
  connection: DatabaseConnection,
  policy: RepositoryPolicy | undefined,
): Promise<readonly string[] | undefined> {
  if (!usablePolicy(policy)) return undefined;
  const rows = await connection
    .repository<{ id: string }>('items')
    .withPolicy(policy)
    .findMany();
  return rows.map((row) => String(row.id));
}

/** R-079 ⑥a：姓名快照与请求标识只从会话/请求头取，和参数一起交给服务层。 */
function actorOf(context: DocContext): {
  readonly id: string; readonly name: string; readonly requestId: string;
} {
  const session = context.get('auth');
  if (session === null || session.user.id === undefined) {
    throw new ApiError({
      status: 'UNAUTHENTICATED',
      reason: 'AUTHENTICATION_REQUIRED',
      domain: DOMAIN,
      message: 'An authenticated user is required.',
    });
  }
  return {
    id: String(session.user.id),
    name: String(session.user.name ?? session.user.id),
    requestId: context.req.header('Idempotency-Key')?.trim() || getRequestId(context),
  };
}

function ruleError(error: unknown, context?: DocContext): never {
  if (!(error instanceof ProcessDocumentRuleError)) throw error;
  switch (error.code) {
    case 'item-forbidden':
      throw forbidden('ITEM_FORBIDDEN');
    case 'not-found':
      throw new ApiError({
        status: 'NOT_FOUND', reason: 'PROCESS_DOC_NOT_FOUND', domain: DOMAIN,
        message: 'The process document was not found.',
      });
    case 'category-invalid':
      throw new ApiError({
        status: 'INVALID_ARGUMENT', reason: 'PROCESS_DOC_CATEGORY_INVALID', domain: DOMAIN,
        message: 'The document category is not one of the four allowed values.',
      });
    case 'file-invalid':
      throw new ApiError({
        status: 'FAILED_PRECONDITION', reason: 'PROCESS_DOC_FILE_INVALID', domain: DOMAIN,
        httpStatus: 422,
        message: 'The file is missing, already bound, or not uploaded by you.',
        cause: error,
      });
    case 'file-type-invalid':
      throw new ApiError({
        status: 'INVALID_ARGUMENT', reason: 'PROCESS_DOC_FILE_TYPE_INVALID', domain: DOMAIN,
        httpStatus: 415,
        message: 'Only jpeg, png, webp and pdf attachments are accepted.',
        cause: error,
      });
    case 'file-too-large':
      throw new ApiError({
        status: 'OUT_OF_RANGE', reason: 'PROCESS_DOC_FILE_TOO_LARGE', domain: DOMAIN,
        httpStatus: 413,
        message: 'The attachment exceeds the size limit.',
        cause: error,
      });
    case 'reason-required':
      throw new ApiError({
        status: 'INVALID_ARGUMENT', reason: 'PROCESS_DOC_REASON_REQUIRED', domain: DOMAIN,
        message: 'A non-empty change reason is required.',
      });
    case 'recipients-invalid':
      throw new ApiError({
        status: 'INVALID_ARGUMENT', reason: 'PROCESS_DOC_RECIPIENTS_INVALID', domain: DOMAIN,
        // 文案在 server/locales，端点只给 defaultValue 兜底。
        message: context === undefined
          ? 'Recipients must be at most 20 distinct existing accounts.'
          : getRequestTranslator(context)('processDocuments.errors.recipientsInvalid', {
            defaultValue: 'Recipients must be at most 20 distinct existing accounts.',
          }),
        cause: error,
      });
    case 'change-duplicate':
      throw new ApiError({
        status: 'ALREADY_EXISTS', reason: 'PROCESS_DOC_CHANGE_DUPLICATE', domain: DOMAIN,
        message: 'This version already has a different change record.',
      });
    case 'page-invalid':
    default:
      throw new ApiError({
        status: 'INVALID_ARGUMENT', reason: 'PROCESS_DOC_PAGE_INVALID', domain: DOMAIN,
        message: 'The page or pageSize is out of range.',
      });
  }
}

/** 下载响应头照现成 doc-files 路由：不嗅探、不缓存、只作附件下载。 */
async function sendFile(
  context: DocContext,
  row: DocFileRecord,
  stream: Readable,
): Promise<Response> {
  const filename = Buffer.from(row.name).toString('utf8');
  const encoded = encodeURIComponent(filename).replace(/['()*]/gu, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  context.header('Cache-Control', 'private, no-store');
  context.header('Content-Type', row.contentType);
  context.header('Content-Length', String(row.size));
  context.header('X-Content-Type-Options', 'nosniff');
  context.header('Content-Security-Policy', "sandbox; default-src 'none'");
  context.header('Content-Disposition', `attachment; filename*=UTF-8''${encoded}`);
  return context.body(Readable.toWeb(stream));
}

type BoundFileRow = {
  id: string;
  owner_type: string;
  owner_id: string | null;
  name: string;
  content_type: string;
  size: number | string;
  storage_key: string;
  disk: string;
  category: string | null;
  created_by_id: string;
  created_at: string | Date;
};

const asRecord = (row: BoundFileRow): DocFileRecord => ({
  id: row.id,
  ownerType: row.owner_type,
  ownerId: row.owner_id,
  name: row.name,
  contentType: row.content_type,
  size: Number(row.size),
  storageKey: row.storage_key,
  disk: row.disk,
  category: row.category ?? null,
  createdById: row.created_by_id,
  createdAt: row.created_at,
});

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes(
  (app) => {
    const router = new Hono<AuthEnv & AuthorizationEnv>();
    const auth = app.container.resolve(authenticationToken);
    const authz = app.container.resolve(authorizationToken);
    const database = app.container.resolve(databaseManagerToken);
    const documents: ProcessDocumentsService = app.container.resolve(processDocumentsToken);
    const docFiles: DocFiles = app.container.resolve(docFilesToken);
    const protection = app.container.resolve(repositoryIdempotencyToken);

    for (const base of ['/process-documents', '/process-documents/*']) {
      router.use(base, auth.required(), authz.middleware());
    }

    const idempotency = async (context: DocContext, next: () => Promise<void>) => {
      requireOrigin(context);
      const key = context.req.header('Idempotency-Key');
      if (key === undefined || key.trim().length === 0) {
        throw new ApiError({
          status: 'INVALID_ARGUMENT', reason: 'OPERATION_KEY_REQUIRED', domain: DOMAIN,
          message: 'A non-empty Idempotency-Key header is required.',
        });
      }
      await next();
    };

    router.get(
      '/process-documents',
      describeRoute({
        tags: ['Process documents'],
        summary: 'List the latest active process document per file, or a chosen status',
        operationId: 'listProcessDocuments',
        responses: {
          '200': {
            description: 'The document page.',
            content: {
              'application/json': {
                schema: resolver(z.object({
                  items: z.array(processDocumentSchema),
                  total: z.number(),
                  page: z.number(),
                  pageSize: z.number(),
                })),
              },
            },
          },
          ...errorResponses,
        },
      }),
      async (context, next) => {
        await authorize(context, 'view');
        await next();
      },
      apiValidator('query', ListProcessDocumentsQuery),
      async (context) => {
        const query = context.req.valid('query');
        const connection = database.connection();
        const policy = await itemPolicy(context);
        const allowedItemIds = await visibleItemIds(connection, policy);
        try {
          return context.json(
            await documents.list({
              ...(query.itemId === undefined ? {} : { itemId: query.itemId }),
              ...(query.category === undefined ? {} : { category: query.category }),
              ...(query.docKey === undefined ? {} : { docKey: query.docKey }),
              status: query.status,
              page: query.page,
              pageSize: query.pageSize,
              allowedItemIds,
            }),
          );
        } catch (error) {
          return ruleError(error);
        }
      },
    );

    router.get(
      '/process-documents/changes',
      describeRoute({
        tags: ['Process documents'],
        summary: 'List recent process document changes (read-only, newest first)',
        description: 'Requires processDocuments.view and items.view, checked before reading.',
        operationId: 'listProcessDocumentChanges',
        responses: {
          '200': {
            description: 'The change page.',
            content: {
              'application/json': {
                schema: resolver(z.object({
                  items: z.array(changeListItemSchema),
                  total: z.number(),
                  page: z.number(),
                  pageSize: z.number(),
                })),
              },
            },
          },
          ...errorResponses,
        },
      }),
      async (context, next) => {
        await authorize(context, 'view');
        await next();
      },
      apiValidator('query', ListProcessDocumentChangesQuery),
      async (context) => {
        const query = context.req.valid('query');
        const connection = database.connection();
        const policy = await itemPolicy(context);
        const allowedItemIds = await visibleItemIds(connection, policy);
        return context.json(await documents.listChanges({
          ...(query.itemId === undefined ? {} : { itemId: query.itemId }),
          ...(query.category === undefined ? {} : { category: query.category }),
          ...(query.from === undefined ? {} : { from: query.from }),
          ...(query.to === undefined ? {} : { to: query.to }),
          page: query.page,
          pageSize: query.pageSize,
          allowedItemIds,
        }));
      },
    );

    router.post(
      '/process-documents',
      describeRoute({
        tags: ['Process documents'],
        summary: 'Upload one process document version',
        operationId: 'createProcessDocument',
        responses: {
          '201': objectResponse(processDocumentSchema, 'The created version'),
          ...errorResponses,
        },
      }),
      async (context, next) => {
        await authorize(context, 'maintain');
        await next();
      },
      idempotency,
      apiValidator('json', CreateProcessDocumentBody),
      async (context) => {
        const body = context.req.valid('json');
        const actor = actorOf(context);
        const connection = database.connection();
        const policy = await itemPolicy(context);
        await assertItemVisible(connection, policy, body.itemId);
        const principal = await protection.principal(context);
        if (principal === undefined) {
          throw new ApiError({
            status: 'PERMISSION_DENIED', reason: 'PRINCIPAL_REQUIRED', domain: DOMAIN,
            message: 'An authenticated principal is required.',
          });
        }
        try {
          const result = await executeIdempotentMutation({
            connection,
            key: context.req.header('Idempotency-Key')!,
            principal,
            operation: `${context.req.method} ${new URL(context.req.url).pathname}`,
            input: body,
            authorize: () => authorize(context, 'maintain'),
            authorizeReplay: () => undefined,
            execute: (tx) => documents.create(tx, body, actor),
          });
          context.header('Idempotency-Replayed', String(result.replayed));
          return context.json(result.data, 201);
        } catch (error) {
          return ruleError(error);
        }
      },
    );

    router.post(
      '/process-documents/:id/changes',
      describeRoute({
        tags: ['Process documents'],
        summary: 'Append one change record and notify the assigned recipients',
        operationId: 'appendProcessDocumentChange',
        responses: {
          '201': objectResponse(changeSchema, 'The appended change record'),
          ...errorResponses,
        },
      }),
      async (context, next) => {
        await authorize(context, 'maintain');
        await next();
      },
      idempotency,
      apiValidator('param', ProcessDocumentIdParam),
      apiValidator('json', CreateProcessDocumentChangeBody),
      async (context) => {
        const body = context.req.valid('json');
        const reason = body.reason ?? '';
        if (reason.trim().length === 0) ruleError(new ProcessDocumentRuleError('reason-required'));
        const actor = actorOf(context);
        const connection = database.connection();
        const knex = await connection.client<Knex>();
        const row = await documents.find(knex, context.req.param('id'));
        if (row === undefined || row.status === 'disabled') {
          ruleError(new ProcessDocumentRuleError('not-found'));
        }
        const policy = await itemPolicy(context);
        await assertItemVisible(connection, policy, row.itemId);
        const principal = await protection.principal(context);
        if (principal === undefined) {
          throw new ApiError({
            status: 'PERMISSION_DENIED', reason: 'PRINCIPAL_REQUIRED', domain: DOMAIN,
            message: 'An authenticated principal is required.',
          });
        }
        try {
          const result = await executeIdempotentMutation({
            connection,
            key: context.req.header('Idempotency-Key')!,
            principal,
            operation: `${context.req.method} ${new URL(context.req.url).pathname}`,
            input: {
              id: context.req.param('id'), reason,
              recipients: body.recipients ?? [],
            },
            authorize: () => authorize(context, 'maintain'),
            authorizeReplay: () => undefined,
            execute: (tx) => documents.appendChange(
              tx, context.req.param('id'), reason, actor, body.recipients,
            ),
          });
          context.header('Idempotency-Replayed', String(result.replayed));
          return context.json(result.data, 201);
        } catch (error) {
          return ruleError(error, context);
        }
      },
    );

    router.post(
      '/process-documents/:id/disable',
      describeRoute({
        tags: ['Process documents'],
        summary: 'Disable one process document version (never re-enable or delete)',
        operationId: 'disableProcessDocument',
        responses: {
          '200': objectResponse(z.object({ id: z.string(), status: z.literal('disabled') }), 'The disabled version'),
          ...errorResponses,
        },
      }),
      async (context, next) => {
        await authorize(context, 'maintain');
        await next();
      },
      idempotency,
      apiValidator('param', ProcessDocumentIdParam),
      async (context) => {
        const actor = actorOf(context);
        const connection = database.connection();
        const knex = await connection.client<Knex>();
        const row = await documents.find(knex, context.req.param('id'));
        if (row === undefined) ruleError(new ProcessDocumentRuleError('not-found'));
        const policy = await itemPolicy(context);
        await assertItemVisible(connection, policy, row.itemId);
        const principal = await protection.principal(context);
        if (principal === undefined) {
          throw new ApiError({
            status: 'PERMISSION_DENIED', reason: 'PRINCIPAL_REQUIRED', domain: DOMAIN,
            message: 'An authenticated principal is required.',
          });
        }
        try {
          const result = await executeIdempotentMutation({
            connection,
            key: context.req.header('Idempotency-Key')!,
            principal,
            operation: `${context.req.method} ${new URL(context.req.url).pathname}`,
            input: { id: context.req.param('id') },
            authorize: () => authorize(context, 'maintain'),
            authorizeReplay: () => undefined,
            execute: (tx) => documents.disable(tx, context.req.param('id'), actor),
          });
          context.header('Idempotency-Replayed', String(result.replayed));
          return context.json(result.data, 200);
        } catch (error) {
          return ruleError(error);
        }
      },
    );

    router.get(
      '/process-documents/:id/download',
      describeRoute({
        tags: ['Process documents'],
        summary: 'Download the bytes of one process document version',
        description: 'Requires processDocuments.download and items.view, checked on every request.',
        operationId: 'downloadProcessDocument',
        responses: {
          '200': { description: 'The document bytes as an attachment.' },
          ...errorResponses,
        },
      }),
      async (context, next) => {
        await authorize(context, 'download');
        await next();
      },
      apiValidator('param', ProcessDocumentIdParam),
      async (context) => {
        const connection = database.connection();
        const knex = await connection.client<Knex>();
        const row = await documents.find(knex, context.req.param('id'));
        if (row === undefined) ruleError(new ProcessDocumentRuleError('not-found'));
        const policy = await itemPolicy(context);
        await assertItemVisible(connection, policy, row.itemId);
        const bound = await knex<BoundFileRow>('doc_files')
          .where({ owner_type: 'processDocument', owner_id: row.id })
          .orderBy('created_at', 'desc')
          .orderBy('id', 'desc')
          .first();
        if (bound === undefined) ruleError(new ProcessDocumentRuleError('not-found'));
        try {
          return await sendFile(context, asRecord(bound), await docFiles.content(asRecord(bound)));
        } catch (error) {
          if (error instanceof ApiError) throw error;
          throw new ApiError({
            status: 'INTERNAL', reason: 'PROCESS_DOC_FILE_UNAVAILABLE', domain: DOMAIN,
            httpStatus: 500,
            message: 'The stored document cannot be read right now.',
            cause: error,
          });
        }
      },
    );

    return new Hono().route('/', router);
  },
);
