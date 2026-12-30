import {
  authenticationToken,
  type AuthEnv,
} from '@nocobase/app-plugin-authentication';
import {
  authorizationToken,
  type AuthorizationEnv,
} from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import {
  AuthorizationDeniedError,
  type AuthorizationDecision,
  type CompositeResourceConditions,
} from '@nocobase/authorization/core';
import {
  ApiError,
  apiErrorResponse,
  apiValidator,
  defineApiRoutes,
  describeRoute,
  getRequestId,
  resolver,
  type ApiErrorStatus,
  type AppApiRouteContribution,
} from '@nocobase/app-server/router';
import {
  getRequestLocale,
  getRequestTranslator,
  type Translator,
} from '@nocobase/i18n/server';
import { Hono, type Context } from 'hono';
import { z } from 'zod';

import { DocFileRuleError } from '../providers/doc-files.js';
import { toLineFieldViolations } from '../providers/line-violations.js';
import {
  reasonOf, ReconciliationRuleError, reconciliationMutationsToken, type VoidPreviewDocType,
} from '../providers/reconciliation.js';
import {
  FinanceRuleError,
  financeMutationsToken,
  financeReaderToken,
  type CreateFinanceInput,
  type FinanceKind,
  type FinanceRuleCode,
  type UpdateFinanceInput,
  type FinanceLogCall,
} from '../providers/finance.js';
import {
  CreateExpenseBody, CreateInvoiceReceiptBody, DeliveryTrackingListSchema,
  ExpenseListQuery, ExpenseListSchema,
  ExpenseSchema, InvoiceReceiptListQuery, InvoiceReceiptListSchema, InvoiceReceiptSchema,
  PayableListQuery, PayableListSchema, SupplierOptionsQuery, SupplierOptionsSchema,
  UpdateExpenseBody, UpdateInvoiceReceiptBody, VoidPreviewQuery, VoidPreviewSchema,
} from './finance-schemas.js';
import { VoidReasonBody } from './schemas.js';

type FinanceContext = Context<AuthEnv & AuthorizationEnv>;
type Decision = AuthorizationDecision<CompositeResourceConditions>;

const RULE_STATUS: Readonly<Record<FinanceRuleCode, { status: ApiErrorStatus; httpStatus?: 422 }>> = {
  'finance-not-found': { status: 'NOT_FOUND' },
  'not-draft': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  voided: { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'line-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'order-not-payable': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'supplier-mixed': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'dict-code-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'person-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'partner-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'recon-not-open': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'settled-overpaid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
};
const RULE_REASON: Readonly<Record<FinanceRuleCode, string>> = {
  'finance-not-found': 'FINANCE_NOT_FOUND',
  'not-draft': 'FINANCE_NOT_DRAFT',
  voided: 'FINANCE_VOIDED',
  'line-invalid': 'FINANCE_LINE_INVALID',
  'order-not-payable': 'FINANCE_ORDER_NOT_PAYABLE',
  'supplier-mixed': 'FINANCE_SUPPLIER_MIXED',
  'dict-code-invalid': 'FINANCE_DICT_CODE_INVALID',
  'person-invalid': 'FINANCE_PERSON_INVALID',
  'partner-invalid': 'FINANCE_PARTNER_INVALID',
  'recon-not-open': 'FINANCE_RECON_NOT_OPEN',
  'settled-overpaid': 'FINANCE_SETTLED_AMOUNT_EXCEEDED',
};

const camelOf = (code: FinanceRuleCode): string =>
  code.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase());

function apiError(error: unknown, translate: Translator, locale: string): never {
  if (error instanceof DocFileRuleError) {
    const status = error.code === 'file-not-found'
      ? 'NOT_FOUND'
      : error.code === 'file-unavailable'
        ? 'FAILED_PRECONDITION'
        : 'INVALID_ARGUMENT';
    throw new ApiError({
      status,
      reason: error.code === 'file-not-found'
        ? 'FILE_NOT_FOUND'
        : error.code === 'file-unavailable'
          ? 'FILE_UNAVAILABLE'
          : 'FILE_TOO_MANY',
      domain: 'finance', message: error.message,
      ...(status === 'FAILED_PRECONDITION' ? { httpStatus: 422 as const } : {}),
      cause: error,
    });
  }
  if (error instanceof ReconciliationRuleError) {
    const notFound = error.code === 'finance-not-found' || error.code === 'recon-not-found';
    throw new ApiError({
      status: notFound ? 'NOT_FOUND' : 'FAILED_PRECONDITION',
      reason: reasonOf(error.code),
      domain: 'reconciliation',
      message: error.message,
      ...(notFound ? {} : { httpStatus: 422 as const }),
      cause: error,
    });
  }
  if (!(error instanceof FinanceRuleError)) throw error;
  const rule = RULE_STATUS[error.code];
  throw new ApiError({
    status: rule.status, reason: RULE_REASON[error.code], domain: 'finance',
    message: error.message,
    localizedMessage: {
      locale,
      message: translate(`finance.errors.${camelOf(error.code)}`, {
        defaultValue: error.message,
      }),
    },
    fieldViolations: toLineFieldViolations(error.violations, error.message, RULE_REASON[error.code]),
    ...(rule.httpStatus === undefined ? {} : { httpStatus: rule.httpStatus }),
    cause: error,
  });
}

async function authorize(
  context: FinanceContext,
  resource: string,
  action: string,
): Promise<Decision> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: resource }, action,
  });
  if (decision.effect === 'deny') throw new AuthorizationDeniedError(decision);
  return decision;
}

async function may(context: FinanceContext, resource: string, action: string): Promise<boolean> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: resource }, action,
  });
  return decision.effect !== 'deny';
}

/** 先授权后读内容：校验器会解析请求体，必须排在它后面。 */
const authorizeFirst = (resource: string, action: string) =>
  async (context: FinanceContext, next: () => Promise<void>): Promise<void> => {
    await authorize(context, resource, action);
    await next();
  };

function actorOf(context: FinanceContext): string {
  const session = context.get('auth');
  if (session === null) {
    throw new ApiError({
      status: 'UNAUTHENTICATED', reason: 'AUTHENTICATION_REQUIRED',
      domain: 'finance', message: 'An authenticated user is required.',
    });
  }
  return String(session.user.id);
}

function logCallOf(context: FinanceContext): FinanceLogCall {
  const session = context.get('auth');
  if (session === null) {
    throw new ApiError({
      status: 'UNAUTHENTICATED', reason: 'AUTHENTICATION_REQUIRED',
      domain: 'finance', message: 'An authenticated user is required.',
    });
  }
  return {
    actor: {
      actorId: String(session.user.id),
      actorName: String(session.user.name ?? session.user.id),
    },
    requestId: context.req.header('Idempotency-Key') ?? getRequestId(context),
  };
}

const withErrors = async <T>(
  context: FinanceContext,
  work: () => Promise<T>,
): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    return apiError(
      error,
      getRequestTranslator(context),
      getRequestLocale(context) ?? 'zh-CN',
    );
  }
};

const objectResponse = (schema: Parameters<typeof resolver>[0], description: string) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});

interface Body {
  [key: string]: unknown;
  expenseDate?: string; invoiceDate?: string; date?: string;
  expenseTypeCode?: string | null; fundAccountCode?: string | null;
  invoiceTypeCode?: string | null; issuerName?: string | null; invoiceNo?: string | null;
  payeeName?: string | null; payeeAccountNo?: string | null;
  payeeBankName?: string | null; payeeBankCode?: string | null;
  supplierId?: string | null;
  bindMode?: 'purchase_order' | 'none' | 'payable_recon' | 'sale_order';
  handlerUserId?: string | null; projectCode?: string | null; remark?: string;
  fileIds?: string[]; amount?: number;
  confirm?: boolean;
  lines?: { purchaseOrderId?: string; payableReconId?: string; salesOrderId?: string; amount: number; note?: string }[];
}
interface Query {
  status?: 'draft' | 'confirmed' | 'void'; supplierId?: string; expenseTypeCode?: string; fundAccountCode?: string;
  invoiceTypeCode?: string; invoiceNo?: string; projectCode?: string;
  initiatorUserId?: string;
  from?: string; to?: string; q?: string; page: number; pageSize: number;
  /** R-021 条目 11：按行上的采购订单反查（到票 / 付款页签）。 */
  purchaseOrderId?: string;
  /** RS-SAL-022：按行上的销售订单反查（销售详情的支出页签）。 */
  salesOrderId?: string;
}

const mapLines = (lines: Body['lines']): CreateFinanceInput['lines'] =>
  lines === undefined ? undefined : lines.map((line) => ({
    purchaseOrderId: line.purchaseOrderId ?? '',
    payableReconId: line.payableReconId,
    salesOrderId: line.salesOrderId,
    amount: line.amount,
    note: line.note,
  }));

function createInput(kind: FinanceKind, body: Body): CreateFinanceInput {
  return {
    date: kind === 'expense' ? body.expenseDate! : body.invoiceDate!,
    bindMode: body.bindMode!,
    typeCode: kind === 'expense' ? body.expenseTypeCode : body.invoiceTypeCode,
    fundAccountCode: body.fundAccountCode,
    issuerName: body.issuerName, invoiceNo: body.invoiceNo,
    payeeName: body.payeeName,
    payeeAccountNo: body.payeeAccountNo,
    payeeBankName: body.payeeBankName,
    payeeBankCode: body.payeeBankCode,
    supplierId: body.supplierId, handlerUserId: body.handlerUserId,
    projectCode: body.projectCode, remark: body.remark, fileIds: body.fileIds,
    amount: body.amount, confirm: body.confirm, lines: mapLines(body.lines),
  };
}

function updateInput(kind: FinanceKind, body: Body): UpdateFinanceInput {
  return {
    date: kind === 'expense' ? body.expenseDate : body.invoiceDate,
    typeCode: kind === 'expense' ? body.expenseTypeCode : body.invoiceTypeCode,
    bindMode: body.bindMode,
    fundAccountCode: body.fundAccountCode,
    issuerName: body.issuerName, invoiceNo: body.invoiceNo,
    payeeName: body.payeeName,
    payeeAccountNo: body.payeeAccountNo,
    payeeBankName: body.payeeBankName,
    payeeBankCode: body.payeeBankCode,
    supplierId: body.supplierId, handlerUserId: body.handlerUserId,
    projectCode: body.projectCode, remark: body.remark, fileIds: body.fileIds,
    amount: body.amount, lines: mapLines(body.lines),
  };
}

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes((app) => {
  const router = new Hono<AuthEnv & AuthorizationEnv>();
  const auth = app.container.resolve(authenticationToken);
  const authz = app.container.resolve(authorizationToken);
  const reader = app.container.resolve(financeReaderToken);
  const mutations = app.container.resolve(financeMutationsToken);
  const reconMutations = app.container.resolve(reconciliationMutationsToken);

  for (const base of [
    '/expenses', '/expenses/*', '/invoice-receipts', '/invoice-receipts/*',
    '/purchase-orders/payable',
    '/finance/delivery-tracking',
    '/finance/void-preview',
  ]) {
    router.use(base, auth.required(), authz.middleware());
  }

  const kinds: readonly {
    kind: FinanceKind; base: string; resource: string; tag: string;
    listQuery: z.ZodTypeAny; createBody: z.ZodTypeAny;
    updateBody: z.ZodTypeAny; schema: Parameters<typeof resolver>[0];
    listSchema: Parameters<typeof resolver>[0]; op: string;
  }[] = [
    {
      kind: 'expense', base: '/expenses', resource: 'expenses', tag: 'Expenses',
      listQuery: ExpenseListQuery, createBody: CreateExpenseBody,
      updateBody: UpdateExpenseBody, schema: ExpenseSchema,
      listSchema: ExpenseListSchema, op: 'Expense',
    },
    {
      kind: 'invoiceReceipt', base: '/invoice-receipts', resource: 'invoiceReceipts',
      tag: 'Invoice receipts', listQuery: InvoiceReceiptListQuery,
      createBody: CreateInvoiceReceiptBody, updateBody: UpdateInvoiceReceiptBody,
      schema: InvoiceReceiptSchema, listSchema: InvoiceReceiptListSchema, op: 'InvoiceReceipt',
    },
  ];

  // 静态路径必须先登记：否则 /expenses/:id 会把 supplier-options 当成单据编号吞掉。
  router.get(
    '/expenses/supplier-options',
    describeRoute({
      tags: ['Finance'], summary: 'List active suppliers for finance',
      operationId: 'listFinanceSupplierOptions',
      responses: {
        '200': objectResponse(SupplierOptionsSchema, 'One page of suppliers'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      if (!(await may(context, 'expenses', 'view'))) {
        await authorize(context, 'invoiceReceipts', 'view');
      }
      await next();
    },
    apiValidator('query', SupplierOptionsQuery),
    async (context) => {
      if (!(await may(context, 'expenses', 'view'))) {
        await authorize(context, 'invoiceReceipts', 'view');
      }
      const query = context.req.valid('query') as Query;
      const result = await reader.supplierOptions(query);
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  for (const config of kinds) {
    router.get(
      config.base,
      describeRoute({
        tags: [config.tag], summary: `List ${config.tag.toLowerCase()}`,
        operationId: `list${config.op}s`,
        responses: {
          '200': objectResponse(config.listSchema, 'One page of records without lines'),
          '401': apiErrorResponse(401), '403': apiErrorResponse(403), '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorize(context, config.resource, 'view');
        await next();
      },
      apiValidator('query', config.listQuery),
      async (context) => {
        await authorize(context, config.resource, 'view');
        const query = context.req.valid('query') as Query;
        const result = await reader.list(config.kind, {
          ...query,
          status: query.status,
          typeCode: config.kind === 'expense' ? query.expenseTypeCode : query.invoiceTypeCode,
          invoiceNo: query.invoiceNo,
        });
        return context.json({ ...result, page: query.page, pageSize: query.pageSize });
      },
    );

    router.get(
      `${config.base}/:id`,
      describeRoute({
        tags: [config.tag], summary: `Read one ${config.tag.toLowerCase()}`,
        operationId: `read${config.op}`,
        responses: {
          '200': objectResponse(config.schema, 'The record with lines, supplier and files'),
          '401': apiErrorResponse(401), '403': apiErrorResponse(403),
          '404': apiErrorResponse(404), '500': apiErrorResponse(500),
        },
      }),
      async (context) => {
        await authorize(context, config.resource, 'view');
        const row = await reader.detail(config.kind, context.req.param('id'));
        if (row === undefined) {
          return apiError(
            new FinanceRuleError('finance-not-found'),
            getRequestTranslator(context),
            getRequestLocale(context) ?? 'zh-CN',
          );
        }
        return context.json(row);
      },
    );

    router.post(
      config.base,
      describeRoute({
        tags: [config.tag], summary: `Create one ${config.tag.toLowerCase()}`,
        operationId: `create${config.op}`,
        responses: {
          '201': objectResponse(config.schema, 'The created record'),
          '400': apiErrorResponse(400), '401': apiErrorResponse(401),
          '403': apiErrorResponse(403), '422': apiErrorResponse(400),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorize(context, config.resource, 'create');
        await next();
      },
      apiValidator('json', config.createBody),
      async (context) => {
        await authorize(context, config.resource, 'create');
        const body = context.req.valid('json') as Body;
        const row = await withErrors(context, () => mutations.create(
          config.kind, createInput(config.kind, body), actorOf(context),
          undefined, logCallOf(context),
        ));
        return context.json(row, 201);
      },
    );

    router.patch(
      `${config.base}/:id`,
      describeRoute({
        tags: [config.tag], summary: `Update a draft ${config.tag.toLowerCase()}`,
        operationId: `update${config.op}`,
        responses: {
          '200': objectResponse(config.schema, 'The updated record'),
          '400': apiErrorResponse(400), '401': apiErrorResponse(401),
          '403': apiErrorResponse(403), '404': apiErrorResponse(404),
          '422': apiErrorResponse(400), '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorize(context, config.resource, 'update');
        await next();
      },
      apiValidator('json', config.updateBody),
      async (context) => {
        await authorize(context, config.resource, 'update');
        const body = context.req.valid('json') as Body;
        const row = await withErrors(context, () => mutations.update(
          config.kind, context.req.param('id'), updateInput(config.kind, body), actorOf(context),
          logCallOf(context),
        ));
        return context.json(row);
      },
    );

    router.post(
      `${config.base}/:id/confirm`,
      describeRoute({
        tags: [config.tag], summary: `Confirm one ${config.tag.toLowerCase()}`,
        operationId: `confirm${config.op}`,
        responses: {
          '200': objectResponse(config.schema, 'The record after the state change'),
          '401': apiErrorResponse(401), '403': apiErrorResponse(403),
          '404': apiErrorResponse(404), '422': apiErrorResponse(400),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeFirst(config.resource, 'confirm'),
      async (context) => {
        await authorize(context, config.resource, 'confirm');
        const row = await withErrors(context, () => mutations.confirm(
          config.kind, context.req.param('id'), actorOf(context),
          undefined, logCallOf(context),
        ));
        return context.json(row);
      },
    );

    router.post(
      `${config.base}/:id/void`,
      describeRoute({
        tags: [config.tag], summary: `Void one ${config.tag.toLowerCase()}`,
        operationId: `void${config.op}`,
        responses: {
          '200': objectResponse(config.schema, 'The record after the state change'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401), '403': apiErrorResponse(403),
          '404': apiErrorResponse(404), '422': apiErrorResponse(400),
          '500': apiErrorResponse(500),
        },
      }),
      authorizeFirst(config.resource, 'void'),
      apiValidator('json', VoidReasonBody),
      async (context) => {
        await authorize(context, config.resource, 'void');
        const row = await withErrors(context, () => mutations.void(
          config.kind, context.req.param('id'), actorOf(context), logCallOf(context),
          context.req.valid('json').reason,
        ));
        return context.json(row);
      },
    );
  }

  /** 财务选采购订单：只有头上的金额与对方的收款信息，没有明细、价格、备注、经办人。 */
  router.get(
    '/purchase-orders/payable',
    describeRoute({
      tags: ['Finance'], summary: 'List payable purchase orders for finance',
      operationId: 'listPayablePurchaseOrders',
      responses: {
        '200': objectResponse(PayableListSchema, 'One page of payable orders'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      if (!(await may(context, 'purchaseOrders', 'financeView'))) {
        await authorize(context, 'purchaseOrders', 'view');
      }
      await next();
    },
    apiValidator('query', PayableListQuery),
    async (context) => {
      if (!(await may(context, 'purchaseOrders', 'financeView'))) {
        await authorize(context, 'purchaseOrders', 'view');
      }
      const query = context.req.valid('query') as Query;
      const result = await reader.payable(query);
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  /**
   * RS-FIN-019：财务侧的采购物品入库追踪表。只读端点，沿用财务已有的
   * `purchaseOrders.financeView` 窄读授权，不新增资源、动作或角色；金额只有财务拿得到。
   */
  router.get(
    '/finance/delivery-tracking',
    describeRoute({
      tags: ['Finance'],
      summary: 'Purchase delivery tracking for finance',
      operationId: 'listFinanceDeliveryTracking',
      responses: {
        '200': objectResponse(DeliveryTrackingListSchema, 'One row per purchase order line and item'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorize(context, 'purchaseOrders', 'financeView');
      await next();
    },
    async (context) => {
      await authorize(context, 'purchaseOrders', 'financeView');
      return context.json(await reader.deliveryTracking());
    },
  );

  const voidPreviewResource: Readonly<Record<string, string>> = {
    incomeRecords: 'incomeRecords',
    saleInvoiceRecords: 'saleInvoiceRecords',
    receivableRecons: 'receivableRecons',
    payableRecons: 'payableRecons',
  };

  /**
   * R-138 第 4 节：作废前说清金额后果。认该单据自己的作废动作；只读干算，不写库。
   */
  router.get(
    '/finance/void-preview',
    describeRoute({
      tags: ['Finance'], summary: 'Preview the money effect of voiding a confirmed document',
      operationId: 'getFinanceVoidPreview',
      responses: {
        '200': objectResponse(VoidPreviewSchema, 'Dry-run amount changes before and after voiding'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      const docType = context.req.query('docType') ?? '';
      const resource = voidPreviewResource[docType];
      if (resource === undefined) {
        throw new ApiError({
          status: 'INVALID_ARGUMENT', reason: 'INVALID_INPUT', domain: 'finance',
          message: 'Unknown docType for void preview.',
        });
      }
      await authorize(context, resource, 'void');
      await next();
    },
    apiValidator('query', VoidPreviewQuery),
    async (context) => {
      const query: { docType: VoidPreviewDocType; docId: string } = context.req.valid('query');
      const resource = voidPreviewResource[query.docType];
      if (resource !== undefined) await authorize(context, resource, 'void');
      const result = await withErrors(context, () => reconMutations.voidPreview(query.docType, query.docId));
      const translate = getRequestTranslator(context);
      return context.json({
        targets: result.targets.map((target) => ({
          ...target,
          label: translate(`finance.voidPreview.labels.${target.field}`, {
            defaultValue: target.field,
          }),
        })),
      });
    },
  );

  return new Hono().route('/', router);
});
