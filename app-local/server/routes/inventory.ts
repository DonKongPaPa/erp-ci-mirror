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
import { databaseManagerToken } from '@nocobase/db';
import {
  getRequestLocale,
  getRequestTranslator,
  type Translator,
} from '@nocobase/i18n/server';
import { Hono, type Context } from 'hono';

import { assertLegacyDocumentWritable } from '../legacy-doc-readonly.js';
import {
  BalanceListQuery,
  BalanceListSchema,
  CreateStockDocBody,
  CreateWarehouseBody,
  OqcWaiveBody,
  DocListQuery,
  StockDocListSchema,
  StockDocSchemaOut,
  StockDetailListQuery,
  StockDetailListSchema,
  TransactionListQuery,
  TransactionListSchema,
  UpdateStockDocBody,
  UpdateWarehouseBody,
  WarehouseListQuery,
  WarehouseListSchema,
} from './inventory-schemas.js';
import { VoidReasonBody } from './schemas.js';
import { stockDetailToken } from '../providers/stock-detail.js';
import { DocFileRuleError } from '../providers/doc-files.js';
import { IqcRuleError } from '../providers/iqc.js';
import { OutsourceRuleError } from '../providers/outsourcing-rules.js';
import {
  ProductUnitRuleError,
  type ProductUnitRuleCode,
} from '../providers/product-units.js';
import {
  StockRuleError,
  stockMutationsToken,
  stockReaderToken,
  type StockRuleCode,
} from '../providers/inventory.js';

/** 物品的两个价格动作：库存明细的基准价与参考金额跟着它们走（与物品列表同两把锁）。 */
type ItemPriceAction = 'viewPurchasePrice' | 'viewSalesPrice';

async function hasItemPriceAction(context: InventoryContext, action: ItemPriceAction): Promise<boolean> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'items' },
    action,
  });
  // 与 items.ts 的 hasItemsAction 同口径：root 的判定是 conditional，只有 deny 才算没有。
  return decision.effect !== 'deny';
}

type InventoryAction =
  | 'warehouseView'
  | 'warehouseManage'
  | 'stockView'
  | 'stockWrite'
  | 'stockPost'
  | 'stockVoid'
  | 'costView'
  | 'stockPriceView';
type InventoryContext = Context<AuthEnv & AuthorizationEnv>;
type InventoryDecision = AuthorizationDecision<CompositeResourceConditions>;

/** 422 不在框架状态表里，同 R-012/R-025 用 httpStatus 显式指定。 */
const RULE_STATUS: Readonly<
  Record<StockRuleCode, { readonly status: ApiErrorStatus; readonly httpStatus?: 422 }>
> = {
  'warehouse-invalid': { status: 'INVALID_ARGUMENT' },
  'warehouse-code-exists': { status: 'ALREADY_EXISTS' },
  'warehouse-not-found': { status: 'NOT_FOUND' },
  'warehouse-code-immutable': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'warehouse-inactive': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'item-inactive': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'item-not-found': { status: 'NOT_FOUND' },
  'line-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'doc-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'doc-reason-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'doc-not-found': { status: 'NOT_FOUND' },
  'doc-not-draft': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'doc-no-required': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'doc-no-taken': { status: 'ALREADY_EXISTS' },
  insufficient: { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'empty-update': { status: 'INVALID_ARGUMENT' },
  'source-required': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'source-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'source-line-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'source-qty-exceeds': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'source-not-allowed': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'source-system-reserved': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'taker-required': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'partner-mismatch': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'line-price-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'discount-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'dict-code-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'person-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'receipt-no-good': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'receipt-exceed-good': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'item-type-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'approval-scope-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'approval-required': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'approval-not-approved': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'approval-rejected': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'approval-pending': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'approval-approved': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'approval-failed': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
};

/** 规则码逐项写死，不用统一前缀拼：任务书点名的是 WAREHOUSE_INACTIVE 这类名字。 */
const RULE_REASON: Readonly<Record<StockRuleCode, string>> = {
  'warehouse-invalid': 'WAREHOUSE_INVALID',
  'warehouse-code-exists': 'WAREHOUSE_CODE_EXISTS',
  'warehouse-not-found': 'WAREHOUSE_NOT_FOUND',
  'warehouse-code-immutable': 'WAREHOUSE_CODE_IMMUTABLE',
  'warehouse-inactive': 'WAREHOUSE_INACTIVE',
  'item-inactive': 'ITEM_INACTIVE',
  'item-not-found': 'ITEM_NOT_FOUND',
  'line-invalid': 'STOCK_LINE_INVALID',
  'doc-invalid': 'STOCK_DOC_INVALID',
  'doc-reason-invalid': 'STOCK_DOC_REASON_INVALID',
  'doc-not-found': 'STOCK_DOC_NOT_FOUND',
  'doc-not-draft': 'STOCK_DOC_NOT_DRAFT',
  'doc-no-required': 'STOCK_DOC_NO_REQUIRED',
  'doc-no-taken': 'STOCK_DOC_NO_TAKEN',
  insufficient: 'STOCK_INSUFFICIENT',
  'empty-update': 'EMPTY_UPDATE',
  'source-required': 'STOCK_SOURCE_REQUIRED',
  'source-invalid': 'STOCK_SOURCE_INVALID',
  'source-line-invalid': 'STOCK_SOURCE_LINE_INVALID',
  'source-qty-exceeds': 'STOCK_SOURCE_QTY_EXCEEDS',
  'source-not-allowed': 'STOCK_SOURCE_NOT_ALLOWED',
  'source-system-reserved': 'STOCK_SOURCE_SYSTEM_RESERVED',
  'taker-required': 'STOCK_TAKER_REQUIRED',
  'partner-mismatch': 'STOCK_PARTNER_MISMATCH',
  'line-price-invalid': 'STOCK_LINE_PRICE_INVALID',
  'discount-invalid': 'STOCK_DISCOUNT_INVALID',
  'dict-code-invalid': 'STOCK_DICT_CODE_INVALID',
  'person-invalid': 'STOCK_PERSON_INVALID',
  'receipt-no-good': 'RECEIPT_NO_GOOD',
  'receipt-exceed-good': 'RECEIPT_EXCEED_GOOD',
  'item-type-invalid': 'ITEM_TYPE_INVALID',
  'approval-scope-invalid': 'STOCK_APPROVAL_SCOPE_INVALID',
  'approval-required': 'STOCK_APPROVAL_REQUIRED',
  'approval-not-approved': 'STOCK_APPROVAL_NOT_APPROVED',
  'approval-rejected': 'STOCK_APPROVAL_REJECTED',
  'approval-pending': 'STOCK_APPROVAL_PENDING',
  'approval-approved': 'STOCK_APPROVAL_APPROVED',
  'approval-failed': 'STOCK_APPROVAL_FAILED',
};

const camelOf = (code: StockRuleCode): string =>
  code.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase());

const objectResponse = (schema: Parameters<typeof resolver>[0], description: string) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});

const unprocessable = objectResponse(
  StockDocSchemaOut,
  'The request violates an inventory rule (422).',
);

/** R-092：入库扫码的规则码与单台码端点用同一份原因名，客户端按 reason 分流。 */
const UNIT_RULE_REASON: Readonly<Record<ProductUnitRuleCode, string>> = {
  'not-found': 'UNIT_NOT_FOUND',
  'state-invalid': 'UNIT_STATE_INVALID',
  'exceed-plan': 'UNIT_EXCEED_PLAN',
  'code-duplicate': 'UNIT_CODE_DUPLICATE',
  'work-order-mismatch': 'UNIT_WORK_ORDER_MISMATCH',
  'already-received': 'UNIT_ALREADY_RECEIVED',
  'qty-mismatch': 'UNIT_QTY_MISMATCH',
  'receipt-exceed-good': 'RECEIPT_EXCEED_GOOD',
  'invalid-input': 'UNIT_INVALID_INPUT',
};

function inventoryApiError(
  error: unknown,
  translate: Translator,
  locale: string,
): ApiError {
  if (error instanceof ProductUnitRuleError) {
    return new ApiError({
      status: error.code === 'not-found' ? 'NOT_FOUND' : 'FAILED_PRECONDITION',
      reason: UNIT_RULE_REASON[error.code],
      domain: 'productUnits',
      message: error.message,
      metadata: error.detail === undefined ? undefined : { reason: error.detail },
      ...(error.code === 'not-found' ? {} : { httpStatus: 422 as const }),
      cause: error,
    });
  }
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
      domain: 'docFiles',
      message: error.message,
      ...(status === 'FAILED_PRECONDITION' ? { httpStatus: 422 as const } : {}),
      cause: error,
    });
  }
  if (error instanceof IqcRuleError) {
    // 复用 IQC 的入库挂点时，新场景的规则码要照设计回，不能笼统落成 IQC_NOT_RELEASABLE。
    const reasons: Partial<Record<string, string>> = {
      'iqc-releasable-exceed': 'IQC_RELEASABLE_EXCEED',
      'fqc-releasable-exceed': 'FQC_RELEASABLE_EXCEED',
      'fqc-received-exceed': 'FQC_RECEIVED_EXCEED',
      'inspection-releasable-exceed': 'INSPECTION_RELEASABLE_EXCEED',
      'fqc-not-releasable': 'FQC_NOT_RELEASABLE',
      'oqc-not-releasable': 'OQC_NOT_RELEASABLE',
      'oqc-releasable-exceed': 'OQC_RELEASABLE_EXCEED',
      'inspection-source-invalid': 'INSPECTION_SOURCE_INVALID',
      'inspection-not-pending': 'INSPECTION_NOT_PENDING',
    };
    const camel = error.code.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase());
    return new ApiError({
      status: 'FAILED_PRECONDITION',
      reason: reasons[error.code] ?? 'IQC_NOT_RELEASABLE',
      domain: 'inspectionOrders',
      message: error.message,
      localizedMessage: {
        locale,
        message: translate(`iqc.errors.${camel}`, {
          reason: error.detail ?? '',
          defaultValue: error.message,
        }),
      },
      metadata: error.detail === undefined ? undefined : { reason: error.detail },
      httpStatus: 422,
      cause: error,
    });
  }
  // R-094：委外过账回写抛出的按行上限错误，经既有过账端点映射成 OUTSOURCE_* 422。
  if (error instanceof OutsourceRuleError) {
    const reason = error.code === 'issue-exceed'
      ? 'OUTSOURCE_ISSUE_EXCEED'
      : error.code === 'receipt-exceed'
        ? 'OUTSOURCE_RECEIPT_EXCEED'
        : 'OUTSOURCE_STATE_INVALID';
    return new ApiError({
      status: 'FAILED_PRECONDITION',
      reason,
      domain: 'outsourcing',
      message: error.message,
      metadata: error.detail === undefined ? undefined : { reason: error.detail },
      httpStatus: 422,
      cause: error,
    });
  }
  if (!(error instanceof StockRuleError)) throw error;
  return stockRuleApiError(error, translate, locale);
}

/**
 * R-068：订单路由生成库存单据时也可能抛 `StockRuleError`（例如迁入订单同一物料
 * 多行）。映射只维护一份 —— 订单路由复用这里，响应体与库存路由同形。
 */
export function stockRuleApiError(
  error: StockRuleError,
  translate: Translator,
  locale: string,
): ApiError {
  const rule = RULE_STATUS[error.code];
  const key = error.code === 'receipt-exceed-good' && error.detail === 'already-received'
    ? 'inventory.errors.receiptAlreadyReceived'
    : `inventory.errors.${camelOf(error.code)}`;
  return new ApiError({
    status: rule.status,
    reason: RULE_REASON[error.code],
    domain: 'inventory',
    message: error.message,
    localizedMessage: {
      locale,
      message: translate(key, {
        reason: error.detail ?? '',
        defaultValue: error.message,
      }),
    },
    metadata: error.detail === undefined ? undefined : { reason: error.detail },
    ...(rule.httpStatus === undefined ? {} : { httpStatus: rule.httpStatus }),
    cause: error,
  });
}

async function authorizeInventory(
  context: InventoryContext,
  action: InventoryAction,
): Promise<InventoryDecision> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'inventory' },
    action,
  });
  if (decision.effect === 'deny') {
    throw new AuthorizationDeniedError(decision);
  }
  return decision;
}

/** R-117：OQC 特批放行的窄动作，只给 root（不授予任何业务权限集）。 */
async function authorizeOqcWaive(context: InventoryContext): Promise<void> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'inspectionOrders' },
    action: 'oqcWaive',
  });
  if (decision.effect === 'deny') throw new AuthorizationDeniedError(decision);
}

/** 操作人。`auth.required()` 已经挡过未登录，这里是给类型收窄的兜底。 */
async function hasAction(
  context: InventoryContext,
  action: InventoryAction,
): Promise<boolean> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'inventory' },
    action,
  });
  return decision.effect !== 'deny';
}

function actorOf(context: InventoryContext): string {
  const session = context.get('auth');
  if (session === null) {
    throw new ApiError({
      status: 'UNAUTHENTICATED',
      reason: 'AUTHENTICATION_REQUIRED',
      domain: 'inventory',
      message: 'An authenticated user is required.',
    });
  }
  return session.user.id;
}

/** R-079：操作人来自会话；请求标识优先用幂等键，缺失由服务层生成一个。 */
function operationOf(context: InventoryContext): {
  readonly actor: { readonly actorId: string; readonly actorName: string };
  readonly requestId: string;
} {
  const actorId = actorOf(context);
  const session = context.get('auth');
  return {
    actor: { actorId, actorName: String(session?.user.name ?? actorId) },
    // 有幂等键就用它；否则用框架的 x-request-id / 生成标识，同一次请求共用。
    requestId: context.req.header('Idempotency-Key') ?? getRequestId(context),
  };
}

const withMappedErrors = async <T>(
  context: InventoryContext,
  work: () => Promise<T>,
): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    throw inventoryApiError(
      error,
      getRequestTranslator(context),
      getRequestLocale(context) ?? 'zh-CN',
    );
  }
};

/** R-119 第二片：公开建单 / 改单只允许订单来源；系统来源类型与来源字段拒绝写入。 */
const PUBLIC_STOCK_SOURCE_TYPES: readonly string[] = ['purchase_order', 'sales_order'];
const RESERVED_STOCK_SOURCE_FIELDS = [
  'stocktakingId', 'transferDocId', 'outsourcingOrderId', 'returnDocId',
  'productionIssueId', 'materialReturnId', 'sourceSystem', 'sourceKey', 'approvalId',
] as const;

function assertPublicStockSourceInput(body: Record<string, unknown>): void {
  if (body.sourceType !== undefined &&
      (typeof body.sourceType !== 'string' ||
        !PUBLIC_STOCK_SOURCE_TYPES.includes(body.sourceType))) {
    throw new StockRuleError('source-system-reserved', 'sourceType');
  }
  for (const key of RESERVED_STOCK_SOURCE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, key)) {
      throw new StockRuleError('source-system-reserved', key);
    }
  }
}

/**
 * R-020 的十一个端点：先授权、再读内容。写在 handler 第一行，进服务之前完成，
 * 所以无授权的人发一个重复编码或空明细的请求得到 403，不是 409/422。
 * 不提供删除：没有 DELETE 路由。
 */

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes(
  (app) => {
    const router = new Hono<AuthEnv & AuthorizationEnv>();
    const auth = app.container.resolve(authenticationToken);
    const authz = app.container.resolve(authorizationToken);
    const reader = app.container.resolve(stockReaderToken);
    const mutations = app.container.resolve(stockMutationsToken);
    const database = app.container.resolve(databaseManagerToken);
    const stockDetail = app.container.resolve(stockDetailToken);

    for (const base of [
      '/warehouses',
      '/warehouses/*',
      '/stock/balances',
      '/stock/detail',
      '/stock/transactions',
      '/stock-docs',
      '/stock-docs/*',
    ]) {
      router.use(base, auth.required(), authz.middleware());
    }

    router.get(
      '/warehouses',
      describeRoute({
        tags: ['Inventory'],
        summary: 'List warehouses',
        operationId: 'listWarehouses',
        responses: {
          '200': objectResponse(WarehouseListSchema, 'One page of warehouses'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeInventory(context, 'warehouseView');
        await next();
      },
      apiValidator('query', WarehouseListQuery),
      async (context) => {
        await authorizeInventory(context, 'warehouseView');
        const query = context.req.valid('query');
        const result = await reader.listWarehouses({
          ...query,
          status: query.status,
          q: query.q,
        });
        return context.json({ ...result, page: query.page, pageSize: query.pageSize });
      },
    );

    router.post(
      '/warehouses',
      describeRoute({
        tags: ['Inventory'],
        summary: 'Create a warehouse',
        description: 'Requires inventory.warehouseManage. The code is hand-written and unique.',
        operationId: 'createWarehouse',
        responses: {
          '201': objectResponse(WarehouseListSchema, 'The created warehouse'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '409': apiErrorResponse(409),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeInventory(context, 'warehouseManage');
        await next();
      },
      apiValidator('json', CreateWarehouseBody),
      async (context) => {
        await authorizeInventory(context, 'warehouseManage');
        const row = await withMappedErrors(context, async () =>
          mutations.createWarehouse(context.req.valid('json'), undefined, operationOf(context)),
        );
        return context.json(row, 201);
      },
    );

    router.patch(
      '/warehouses/:id',
      describeRoute({
        tags: ['Inventory'],
        summary: 'Update a warehouse',
        description: 'Requires inventory.warehouseManage. The code is immutable (422).',
        operationId: 'updateWarehouse',
        responses: {
          '200': objectResponse(WarehouseListSchema, 'The updated warehouse'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '422': unprocessable,
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeInventory(context, 'warehouseManage');
        await next();
      },
      apiValidator('json', UpdateWarehouseBody),
      async (context) => {
        await authorizeInventory(context, 'warehouseManage');
        const body = context.req.valid('json');
        if (Object.prototype.hasOwnProperty.call(body, 'code')) {
          throw inventoryApiError(
            new StockRuleError('warehouse-code-immutable'),
            getRequestTranslator(context),
            getRequestLocale(context) ?? 'zh-CN',
          );
        }
        const row = await withMappedErrors(context, async () =>
          mutations.updateWarehouse(context.req.param('id'), body, undefined, operationOf(context)),
        );
        return context.json(row);
      },
    );

    router.get(
      '/stock/balances',
      describeRoute({
        tags: ['Inventory'],
        summary: 'List stock balances',
        operationId: 'listStockBalances',
        responses: {
          '200': objectResponse(BalanceListSchema, 'One page of balances'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        const allowed = await hasAction(context, 'stockView') || await hasAction(context, 'costView');
        if (!allowed) await authorizeInventory(context, 'stockView');
        await next();
      },
      apiValidator('query', BalanceListQuery),
      async (context) => {
        const allowed = await hasAction(context, 'stockView') || await hasAction(context, 'costView');
        if (!allowed) await authorizeInventory(context, 'stockView');
        const query = context.req.valid('query');
        const withCost = await hasAction(context, 'costView');
        const result = await reader.listBalances(query, withCost);
        return context.json({ ...result, page: query.page, pageSize: query.pageSize });
      },
    );

    router.get(
      '/stock/detail',
      describeRoute({
        tags: ['Inventory'],
        summary: 'Stock detail by item',
        description:
          'Requires inventory.stockView, the same grant as GET /stock/balances. One row per item; quantities are computed when read (on-hand, sales occupied, production occupied, available, purchase in transit, in production, projected available) and per-warehouse on-hand. basePurchasePrice and referenceAmount appear only with items.viewPurchasePrice, baseSalesPrice only with items.viewSalesPrice. Sorted by item code ascending.',
        operationId: 'listStockDetail',
        responses: {
          '200': objectResponse(StockDetailListSchema, 'One page of stock detail rows'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeInventory(context, 'stockView');
        await next();
      },
      apiValidator('query', StockDetailListQuery),
      async (context) => {
        await authorizeInventory(context, 'stockView');
        const query = context.req.valid('query');
        const withPrice: { purchase: boolean; sales: boolean } = {
          purchase: await hasItemPriceAction(context, 'viewPurchasePrice'),
          sales: await hasItemPriceAction(context, 'viewSalesPrice'),
        };
        const result = await stockDetail.list(query, withPrice);
        return context.json({ ...result, page: query.page, pageSize: query.pageSize });
      },
    );

    router.get(
      '/stock/transactions',
      describeRoute({
        tags: ['Inventory'],
        summary: 'List stock transactions',
        operationId: 'listStockTransactions',
        responses: {
          '200': objectResponse(TransactionListSchema, 'One page of transactions'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeInventory(context, 'stockView');
        await next();
      },
      apiValidator('query', TransactionListQuery),
      async (context) => {
        await authorizeInventory(context, 'stockView');
        const query = context.req.valid('query');
        const result = await reader.listTransactions(query);
        return context.json({ ...result, page: query.page, pageSize: query.pageSize });
      },
    );

    router.get(
      '/stock-docs',
      describeRoute({
        tags: ['Inventory'],
        summary: 'List stock documents',
        operationId: 'listStockDocs',
        responses: {
          '200': objectResponse(StockDocListSchema, 'One page of documents without lines'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeInventory(context, 'stockView');
        await next();
      },
      apiValidator('query', DocListQuery),
      async (context) => {
        await authorizeInventory(context, 'stockView');
        const withPrice = await hasAction(context, 'stockPriceView');
        const query = context.req.valid('query');
        const result = await reader.listDocs({
          docType: query.docType,
          status: query.status,
          q: query.q,
          from: query.from,
          to: query.to,
          dateField: query.dateField,
          reason: query.reason,
          partnerId: query.partnerId,
          customerId: query.customerId,
          supplierId: query.supplierId,
          projectCode: query.projectCode,
          handlerUserId: query.handlerUserId,
          takerDepartmentId: query.takerDepartmentId,
          stocktakingId: query.stocktakingId,
          transferDocId: query.transferDocId,
          returnDocId: query.returnDocId,
          warehouseId: query.warehouseId,
          itemId: query.itemId,
          sourceType: query.sourceType,
          sourceId: query.sourceId,
          salesOrderId: query.salesOrderId,
          page: query.page,
          pageSize: query.pageSize,
        }, withPrice);
        return context.json({ ...result, page: query.page, pageSize: query.pageSize });
      },
    );

    router.get(
      '/stock-docs/:id',
      describeRoute({
        tags: ['Inventory'],
        summary: 'Read one stock document with its lines',
        operationId: 'readStockDoc',
        responses: {
          '200': objectResponse(StockDocSchemaOut, 'The document with lines'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '500': apiErrorResponse(500),
        },
      }),
      async (context) => {
        await authorizeInventory(context, 'stockView');
        const withPrice = await hasAction(context, 'stockPriceView');
        const row = await reader.detailDoc(context.req.param('id'), withPrice);
        if (row === undefined) {
          throw inventoryApiError(
            new StockRuleError('doc-not-found'),
            getRequestTranslator(context),
            getRequestLocale(context) ?? 'zh-CN',
          );
        }
        return context.json(row);
      },
    );

    router.post(
      '/stock-docs',
      describeRoute({
        tags: ['Inventory'],
        summary: 'Create a stock document with lines',
        description:
          'Requires inventory.stockWrite. The document number is taken from the code generator in the same transaction unless useSystemNumber is false, in which case the hand-filled docNo (1-64 characters, unique) is used: empty is 422 STOCK_DOC_NO_REQUIRED and a duplicate is 409 STOCK_DOC_NO_TAKEN. When useSystemNumber is true or omitted any docNo in the body is ignored. The document starts as draft.',
        operationId: 'createStockDoc',
        responses: {
          '201': objectResponse(StockDocSchemaOut, 'The created document with lines'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '422': unprocessable,
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeInventory(context, 'stockWrite');
        await next();
      },
      apiValidator('json', CreateStockDocBody),
      async (context) => {
        await authorizeInventory(context, 'stockWrite');
        const row = await withMappedErrors(context, async () => {
          const body = context.req.valid('json');
          assertPublicStockSourceInput(body);
          return mutations.createDoc(body, actorOf(context), undefined, operationOf(context));
        });
        return context.json(row, 201);
      },
    );

    router.patch(
      '/stock-docs/:id',
      describeRoute({
        tags: ['Inventory'],
        summary: 'Replace the lines of a draft stock document',
        description:
          'Requires inventory.stockWrite. Drafts only; lines are replaced as a whole. A posted or void document is 422.',
        operationId: 'updateStockDoc',
        responses: {
          '200': objectResponse(StockDocSchemaOut, 'The updated document with lines'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '422': unprocessable,
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeInventory(context, 'stockWrite');
        await next();
      },
      apiValidator('json', UpdateStockDocBody),
      async (context) => {
        await authorizeInventory(context, 'stockWrite');
        await assertLegacyDocumentWritable(database, 'stock_docs', context.req.param('id'));
        const row = await withMappedErrors(context, async () => {
          const body = context.req.valid('json');
          assertPublicStockSourceInput(body);
          return mutations.updateDoc(
            context.req.param('id'), body, actorOf(context), undefined, operationOf(context),
          );
        });
        return context.json(row);
      },
    );

    router.post(
      '/stock-docs/:id/post',
      describeRoute({
        tags: ['Inventory'],
        summary: 'Post a draft stock document',
        description:
          'Requires inventory.stockPost. Changes balances and writes transactions in one transaction; insufficient stock returns 422 STOCK_INSUFFICIENT and rolls the whole document back.',
        operationId: 'postStockDoc',
        responses: {
          '200': objectResponse(StockDocSchemaOut, 'The posted document'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '422': unprocessable,
          '500': apiErrorResponse(500),
        },
      }),
      async (context) => {
        await authorizeInventory(context, 'stockPost');
        await assertLegacyDocumentWritable(database, 'stock_docs', context.req.param('id'));
        // R-119 第二片：管理员（root / unrestricted 权限集）过账手工其他出库时直通审批闸门。
        const directPost = (await context.get('authz').snapshot()).unrestricted;
        const row = await withMappedErrors(context, async () =>
          mutations.post(
            context.req.param('id'), actorOf(context), undefined, operationOf(context),
            undefined, { directPost },
          ),
        );
        return context.json(row);
      },
    );

    /**
     * R-119 第二片：手工新建的其他出库提交审批。认出库单的过账动作（不新增授权）；
     * 仅手工 other_out 草稿能提交，提交后写 approvalId、锁改。
     */
    router.post(
      '/stock-docs/:id/submit-approval',
      describeRoute({
        tags: ['Inventory'],
        summary: 'Submit a manual other-out draft for approval',
        description:
          'Requires inventory.stockPost. Only a manual other-out draft can be submitted; approval is created in the same transaction and approvalId is written to the document. While the approval is in progress or approved the document cannot be changed or submitted again.',
        operationId: 'submitStockDocApproval',
        responses: {
          '200': objectResponse(StockDocSchemaOut, 'The document with its approval'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '422': unprocessable,
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeInventory(context, 'stockPost');
        await next();
      },
      async (context) => {
        await authorizeInventory(context, 'stockPost');
        await assertLegacyDocumentWritable(database, 'stock_docs', context.req.param('id'));
        const row = await withMappedErrors(context, async () =>
          mutations.submitApproval(
            context.req.param('id'), actorOf(context), undefined, operationOf(context),
          ),
        );
        return context.json(row);
      },
    );

    /**
     * R-117 特批：OQC 未通过时由 root 显式放行。窄动作 `inspectionOrders.oqcWaive`
     * 不授任何业务角色；理由缺失由 recordOperation 回 400，放行与留痕同一事务。
     */
    router.post(
      '/stock-docs/:id/oqc-waive',
      describeRoute({
        tags: ['Inventory'],
        summary: 'Waive a failed OQC gate with a recorded reason (root only)',
        operationId: 'waiveOqcInspection',
        responses: {
          '200': objectResponse(StockDocSchemaOut, 'The posted document'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '422': unprocessable,
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeOqcWaive(context);
        await next();
      },
      apiValidator('json', OqcWaiveBody),
      async (context) => {
        await authorizeOqcWaive(context);
        await assertLegacyDocumentWritable(database, 'stock_docs', context.req.param('id'));
        const directPost = (await context.get('authz').snapshot()).unrestricted;
        const body = context.req.valid('json');
        const row = await withMappedErrors(context, async () =>
          mutations.post(
            context.req.param('id'), actorOf(context), undefined, operationOf(context),
            { reason: body.reason ?? '' }, { directPost },
          ),
        );
        return context.json(row);
      },
    );

    router.post(
      '/stock-docs/:id/void',
      describeRoute({
        tags: ['Inventory'],
        summary: 'Void a draft stock document',
        description:
          'Requires inventory.stockVoid. Drafts only; a posted document cannot be voided (no red reversal in this MVP).',
        operationId: 'voidStockDoc',
        responses: {
          '200': objectResponse(StockDocSchemaOut, 'The voided document'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '422': unprocessable,
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeInventory(context, 'stockVoid');
        await next();
      },
      apiValidator('json', VoidReasonBody),
      async (context) => {
        await authorizeInventory(context, 'stockVoid');
        await assertLegacyDocumentWritable(database, 'stock_docs', context.req.param('id'));
        const row = await withMappedErrors(context, async () =>
          mutations.void(context.req.param('id'), actorOf(context), undefined, operationOf(context), context.req.valid('json').reason),
        );
        return context.json(row);
      },
    );

    return new Hono().route('/', router);
  },
);
