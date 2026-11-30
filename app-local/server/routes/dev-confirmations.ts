import { requireSignInSession } from '@nocobase/app-plugin-api-keys/server';
import {
  authenticationToken,
  type AuthEnv,
} from '@nocobase/app-plugin-authentication/server';
import {
  authorizationToken,
  type AppAuthorization,
} from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import {
  ApiError,
  apiErrorResponse,
  apiValidator,
  dataResponse,
  defineApiRoutes,
  describeRoute,
  type AppApiRouteContribution,
} from '@nocobase/app-server/router';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';

import {
  answerError,
  appendAnswer,
  appendClarification,
  asAnswerAttachment,
  asConfirmationLink,
  buildSnapshot,
  CONFIRMATION_ATTACHMENT_MAX_BYTES,
  CONFIRMATION_LINK_TITLE_MAX,
  CONFIRMATION_LINK_URL_MAX,
  InvalidConfirmationAnswer,
  InvalidConfirmationClarification,
  type ConfirmationSnapshot,
} from '../dev-tools/confirmations.js';
import {
  ConfirmationsAttachmentError,
  ConfirmationsUnavailable,
  mutateState,
  readAttachment,
  readConfirmationState,
  readQuestions,
  saveAttachment,
} from '../dev-tools/confirmations-files.js';
import { isDevAccountSwitcherEnabled } from '../dev-tools/settings.js';

/**
 * R-083 待确认事项的端点。沿用开发工具的开关：关着、或不是开发环境就一条路由都不注册（404）。
 * 开着时先认会话、再判管理员、最后才读文件 —— 403 的响应体里不会有任何问题文本。
 * 没有修改与删除端点：答复只能追加。这个模块只由 `server/dev-tools/register.ts` 动态引入（R-073）。
 */

const AnswerAttachmentSchema = z.object({
  file: z.string(),
  name: z.string(),
  size: z.number(),
  at: z.string(),
});
const LinkSchema = z.object({
  title: z.string().max(CONFIRMATION_LINK_TITLE_MAX),
  url: z.string().max(CONFIRMATION_LINK_URL_MAX),
});
/** 手机粘贴拿到的是 File：浏览器读成 data URL 后走 JSON，不引第三方 multipart 库。 */
const AttachmentUploadSchema = z.object({ name: z.string(), data: z.string() });

const AnswerSchema = z.object({
  // 单选传字符串、多选传字符串数组；具体是否合法由 answerError 按题目判定。
  answer: z.union([z.string(), z.array(z.string())]),
  note: z.string().optional(),
  // 形状再经 confirmations-validation.mjs 逐条验：路径、大小、时刻、链接协议都按同一份规则。
  attachments: z.array(AnswerAttachmentSchema).optional(),
  links: z.array(LinkSchema).optional(),
});

/** note 可空（「可不填」），非空时 1 到 2000 字。 */
const ClarificationSchema = z.object({
  note: z.string().max(2000).optional(),
});

const QuestionSchema = z.object({
  id: z.string(),
  topic: z.string(),
  question: z.string(),
  default: z.string(),
  options: z.array(z.string()).optional(),
  multi: z.boolean().optional(),
  source: z.string(),
  closed: z.boolean().optional(),
  latestAnswer: z
    .object({
      id: z.string(),
      answer: z.union([z.string(), z.array(z.string())]),
      note: z.string(),
      at: z.string(),
      attachments: z.array(AnswerAttachmentSchema).optional(),
      links: z.array(LinkSchema).optional(),
    })
    .nullable(),
  attachments: z.array(z.object({ file: z.string(), name: z.string() })).optional(),
  links: z.array(LinkSchema).optional(),
  processed: z
    .object({
      id: z.string(),
      status: z.enum(['landed', 'followup', 'withdrawn']),
      ref: z.string(),
      at: z.string(),
      note: z.string(),
    })
    .nullable(),
  group: z.enum(['pending', 'awaiting', 'answered', 'processed']),
  clarifications: z.array(
    z.object({
      note: z.string(),
      at: z.string(),
      answeredAt: z.string().nullable(),
    }),
  ),
  explanations: z.array(
    z.object({ at: z.string(), asked: z.string(), text: z.string() }),
  ),
});

const SnapshotSchema = z.object({
  generatedAt: z.string(),
  counts: z.object({
    pending: z.number(),
    answered: z.number(),
    processed: z.number(),
  }),
  questions: z.array(QuestionSchema),
});

function adminOnly(): ApiError {
  return new ApiError({
    status: 'PERMISSION_DENIED',
    reason: 'DEV_TOOLS_ADMIN_ONLY',
    domain: 'devTools',
    message: 'The confirmations page is available to administrators only.',
  });
}

function badRequest(reason: string): ApiError {
  return new ApiError({
    status: 'INVALID_ARGUMENT',
    reason,
    domain: 'devTools',
    message: 'The answer is not valid.',
  });
}

function badClarification(reason: string): ApiError {
  return new ApiError({
    status: 'INVALID_ARGUMENT',
    reason,
    domain: 'devTools',
    message: 'The clarification request is not valid.',
  });
}

function badAttachment(reason: string): ApiError {
  return new ApiError({
    status: 'INVALID_ARGUMENT',
    reason,
    domain: 'devTools',
    message: 'The attachment is not valid.',
  });
}

function unavailable(error: unknown): ApiError {
  return new ApiError({
    status: 'UNAVAILABLE',
    reason: 'CONFIRMATIONS_SOURCE_MISSING',
    domain: 'devTools',
    message: error instanceof Error ? error.message : '待确认事项的数据源读取失败',
  });
}

/** 「管理员」是不受限权限集的指派人，与需求池看板同一判定。 */
async function requireAdmin(
  context: Context<AuthEnv>,
  authz: AppAuthorization,
): Promise<void> {
  const userId = context.get('auth')?.user?.id;
  if (userId === undefined || userId === null) throw adminOnly();
  const effective = await authz.permissionSets.getEffective({
    principal: { type: 'user', id: String(userId) },
  });
  const admin = effective.some(
    (set) => authz.permissionSets.protection(set.key)?.unrestricted === true,
  );
  if (!admin) throw adminOnly();
}

export function createConfirmationsRoutes(): AppApiRouteContribution<Application> {
  return defineApiRoutes((app) => {
    if (!isDevAccountSwitcherEnabled(app)) return new Hono();
    const router = new Hono<AuthEnv>();
    const auth = app.container.resolve(authenticationToken);
    const authz = app.container.resolve(authorizationToken);

    // Hono 的 use 只匹配精确路径，子路径要另外挂一层，否则 POST 上没有会话、会被误判为 403。
    router.use('/dev/confirmations', auth.optional(), requireSignInSession());
    router.use('/dev/confirmations/*', auth.optional(), requireSignInSession());

    router.get(
      '/dev/confirmations',
      describeRoute({
        tags: ['Dev tools'],
        summary: 'Read the pending confirmations',
        description:
          'Development builds only, administrators only. Reads the question list and the untracked state file on every request; never writes the question list.',
        operationId: 'getDevConfirmations',
        responses: {
          '200': dataResponse(SnapshotSchema),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '503': apiErrorResponse(503),
        },
      }),
      async (context) => {
        await requireAdmin(context, authz);
        try {
          const [questions, state] = await Promise.all([
            readQuestions(),
            readConfirmationState(),
          ]);
          const snapshot: ConfirmationSnapshot = buildSnapshot(questions, state);
          return context.json({ data: snapshot });
        } catch (error) {
          if (error instanceof ConfirmationsUnavailable) throw unavailable(error);
          throw error;
        }
      },
    );

    // 附图上传与读取只走开发工具路由：管理员先过，才碰本机 `.local/` 里的文件。
    // 与业务单据附件不同，这里不接任何单据授权，也不往业务附件表写一行。
    // base64 比原图大约多三分之一，外层限制放宽到两倍；真正的 5 MiB 判据按解码后的字节数。
    const ATTACHMENT_BODY_MAX = CONFIRMATION_ATTACHMENT_MAX_BYTES * 2 + 64 * 1024;

    router.post(
      '/dev/confirmations/:id/attachments',
      describeRoute({
        tags: ['Dev tools'],
        summary: 'Upload one image attachment for a confirmation',
        operationId: 'postDevConfirmationAttachment',
        responses: {
          '201': dataResponse(z.object({ file: z.string(), name: z.string(), size: z.number(), at: z.string() })),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
        },
      }),
      async (context, next) => {
        await requireAdmin(context, authz);
        await next();
      },
      bodyLimit({
        maxSize: ATTACHMENT_BODY_MAX,
        onError: (c: Context) =>
          c.json(
            {
              error: {
                status: 'INVALID_ARGUMENT',
                reason: 'TOO_LARGE',
                domain: 'devTools',
                message: 'The attachment is too large.',
              },
            },
            400,
          ),
      }),
      apiValidator('json', AttachmentUploadSchema),
      async (context) => {
        await requireAdmin(context, authz);
        const id = context.req.param('id');
        const { name, data } = context.req.valid('json');
        const matched = /^data:([a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/u.exec(
          data,
        );
        if (!matched) throw badAttachment('INVALID_BODY');
        const bytes = new Uint8Array(Buffer.from(matched[2] ?? '', 'base64'));
        if (bytes.length > CONFIRMATION_ATTACHMENT_MAX_BYTES) {
          throw badAttachment('TOO_LARGE');
        }
        const questions = await readQuestions();
        if (!questions.some((question) => question.id === id)) {
          throw badRequest('UNKNOWN_ID');
        }
        try {
          const saved = await saveAttachment(id, {
            name,
            type: matched[1] ?? '',
            size: bytes.length,
            bytes,
          });
          return context.json({ data: saved }, 201);
        } catch (error) {
          if (error instanceof ConfirmationsAttachmentError) {
            throw badAttachment(error.code);
          }
          throw error;
        }
      },
    );

    router.get(
      '/dev/confirmations/:id/attachments/:name/content',
      describeRoute({
        tags: ['Dev tools'],
        summary: 'Read one confirmation attachment',
        responses: {
          '200': { description: 'The image bytes.' },
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
        },
      }),
      async (context) => {
        await requireAdmin(context, authz);
        try {
          const { bytes, contentType } = await readAttachment(
            context.req.param('id'),
            context.req.param('name'),
          );
          context.header('Cache-Control', 'private, no-store');
          context.header('Content-Type', contentType);
          context.header('Content-Length', String(bytes.length));
          context.header('X-Content-Type-Options', 'nosniff');
          context.header('Content-Security-Policy', "default-src 'none'");
          return context.body(Uint8Array.from(bytes));
        } catch (error) {
          if (error instanceof ConfirmationsAttachmentError) {
            throw badAttachment(error.code);
          }
          throw error;
        }
      },
    );

    router.post(
      '/dev/confirmations/:id/answers',
      describeRoute({
        tags: ['Dev tools'],
        summary: 'Append an answer to a pending confirmation',
        description:
          'Development builds only, administrators only. Appends an answer; a single-choice answer must be one listed option, a multi-choice answer is an array of listed options.',
        operationId: 'postDevConfirmationAnswer',
        responses: {
          '201': dataResponse(SnapshotSchema),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '503': apiErrorResponse(503),
        },
      }),
      async (context, next) => {
        await requireAdmin(context, authz);
        await next();
      },
      apiValidator('json', AnswerSchema),
      async (context) => {
        await requireAdmin(context, authz);
        const id = context.req.param('id');
        const body = context.req.valid('json');
        const note = body.note ?? '';
        try {
          const questions = await readQuestions();
          const question = questions.find((item) => item.id === id);
          if (question === undefined) throw badRequest('UNKNOWN_ID');
          // 多选题统一按数组存；老调用方给单字符串时归一成一项，状态文件里形状一致。
          const answer =
            question.multi === true && typeof body.answer === 'string'
              ? [body.answer]
              : body.answer;
          const reason = answerError(question, answer);
          if (reason !== null) throw badRequest(reason);
          // 附图与链接走服务端那一份校验：坏形状、跨题路径、非 http 链接一律 400。
          const attachments = body.attachments?.map((entry) => {
            const valid = asAnswerAttachment(entry, id);
            if (valid === undefined) throw badAttachment('INVALID_ATTACHMENT');
            return valid;
          });
          const links = body.links?.map((entry) => {
            const valid = asConfirmationLink(entry);
            if (valid === undefined) throw badAttachment('INVALID_LINK');
            return valid;
          });
          const at = new Date().toISOString();
          const state = await mutateState((current) => {
            const next = appendAnswer(current, id, answer, note, at, attachments, links);
            return { state: next, result: next };
          });
          return context.json({ data: buildSnapshot(questions, state) }, 201);
        } catch (error) {
          if (error instanceof InvalidConfirmationAnswer) {
            throw badRequest(error.reason);
          }
          if (error instanceof ConfirmationsUnavailable) throw unavailable(error);
          throw error;
        }
      },
    );

    router.post(
      '/dev/confirmations/:id/clarifications',
      describeRoute({
        tags: ['Dev tools'],
        summary: 'Ask for a clarification on a pending confirmation',
        description:
          'Development builds only, administrators only. Appends a clarification request; the question waits for an explanation from the main session.',
        operationId: 'postDevConfirmationClarification',
        responses: {
          '201': dataResponse(SnapshotSchema),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '503': apiErrorResponse(503),
        },
      }),
      async (context, next) => {
        await requireAdmin(context, authz);
        await next();
      },
      apiValidator('json', ClarificationSchema),
      async (context) => {
        // 和答复端点一样：先认管理员，再读清单，403 的响应里不带任何题目文本。
        await requireAdmin(context, authz);
        const id = context.req.param('id');
        const note = context.req.valid('json').note ?? '';
        try {
          const questions = await readQuestions();
          const question = questions.find((item) => item.id === id);
          if (question === undefined)
            throw new InvalidConfirmationClarification('UNKNOWN_ID');
          if (note.length > 2000)
            throw new InvalidConfirmationClarification('TOO_LONG');
          const at = new Date().toISOString();
          const state = await mutateState((current) => {
            const next = appendClarification(current, id, note, at);
            return { state: next, result: next };
          });
          return context.json({ data: buildSnapshot(questions, state) }, 201);
        } catch (error) {
          if (error instanceof InvalidConfirmationClarification)
            throw badClarification(error.reason);
          if (error instanceof ConfirmationsUnavailable) throw unavailable(error);
          throw error;
        }
      },
    );

    return new Hono().route('/', router);
  });
}

export const apiRoutes = createConfirmationsRoutes();

export default apiRoutes;
