import {
  authenticationToken,
  type AuthEnv,
} from '@nocobase/app-plugin-authentication';
import {
  authorizationToken,
  type AuthorizationEnv,
} from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import { databaseManagerToken } from '@nocobase/db';
import type { Knex } from 'knex';
import {
  AuthorizationDeniedError,
  type CompositeResourceConditions,
  type AuthorizationDecision,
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

import {
  CreateItemBody,
  ItemListQuery,
  ItemListSchema,
  ItemLookupQuery,
  ItemLookupSchema,
  ItemOptionsQuery,
  ItemOptionsSchema,
  ItemRelationsSchema,
  ItemSchema,
  UpdateItemBody,
} from './schemas.js';
import {
  itemsMutationsToken,
  itemsReaderToken,
  ItemRuleError,
  type ItemRecord,
  type ItemRuleCode,
} from '../providers/items.js';
import {
  DocFileRuleError,
  docFilesToken,
  type DocFileView,
} from '../providers/doc-files.js';

/** 导出复用导入工具的列名与 CSV 约定：引号包住逗号、双引号转义，UTF-8 带 BOM 给 Excel。 */
function csvCell(value: string): string {
  return /[",\r\n]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export type ItemsAction = 'view' | 'create' | 'manage';
export type ItemsContext = Context<AuthEnv & AuthorizationEnv>;
export type ItemsDecision = AuthorizationDecision<CompositeResourceConditions>;

/** 422 不在框架状态表里，用 httpStatus 显式指定（同 shifts.ts）。 */
const RULE_STATUS: Readonly<
  Record<ItemRuleCode, { readonly status: ApiErrorStatus; readonly httpStatus?: 422 }>
> = {
  'invalid-input': { status: 'INVALID_ARGUMENT' },
  'item-not-found': { status: 'NOT_FOUND' },
  'unit-not-found': { status: 'NOT_FOUND' },
  'category-not-found': { status: 'NOT_FOUND' },
  'code-taken': { status: 'ALREADY_EXISTS' },
  'unit-code-taken': { status: 'ALREADY_EXISTS' },
  'category-code-taken': { status: 'ALREADY_EXISTS' },
  'item-code-immutable': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'empty-patch': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'unit-in-use': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'unit-inactive': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'category-inactive': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'item-inactive': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'invalid-parent': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'limit-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'aux-unit-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'number-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'category-too-deep': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'image-too-many': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'file-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'lookup-not-found': { status: 'NOT_FOUND' },
  'lookup-ambiguous': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'create-price-forbidden': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
};

/** 稳定的规则码；前端按 reason 分支，文案在 server/locales。 */
const REASON: Readonly<Record<ItemRuleCode, string>> = {
  'invalid-input': 'ITEM_INVALID_INPUT',
  'item-not-found': 'ITEM_NOT_FOUND',
  'unit-not-found': 'UNIT_NOT_FOUND',
  'category-not-found': 'CATEGORY_NOT_FOUND',
  'code-taken': 'ITEM_CODE_TAKEN',
  'unit-code-taken': 'UNIT_CODE_TAKEN',
  'category-code-taken': 'CATEGORY_CODE_TAKEN',
  'item-code-immutable': 'ITEM_CODE_IMMUTABLE',
  'empty-patch': 'ITEM_EMPTY_PATCH',
  'unit-in-use': 'UNIT_IN_USE',
  'unit-inactive': 'UNIT_INACTIVE',
  'category-inactive': 'CATEGORY_INACTIVE',
  'item-inactive': 'ITEM_INACTIVE',
  'invalid-parent': 'CATEGORY_INVALID_PARENT',
  'limit-invalid': 'ITEM_LIMIT_INVALID',
  'aux-unit-invalid': 'ITEM_AUX_UNIT_INVALID',
  'number-invalid': 'ITEM_NUMBER_INVALID',
  'category-too-deep': 'CATEGORY_TOO_DEEP',
  'image-too-many': 'ITEM_IMAGE_TOO_MANY',
  'file-invalid': 'ITEM_FILE_INVALID',
  'lookup-not-found': 'ITEM_LOOKUP_NOT_FOUND',
  'lookup-ambiguous': 'ITEM_LOOKUP_AMBIGUOUS',
  'create-price-forbidden': 'ITEM_CREATE_PRICE_FORBIDDEN',
};

const camelOf = (code: ItemRuleCode): string =>
  code.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase());

export const objectResponse = (
  schema: Parameters<typeof resolver>[0],
  description: string,
) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});

export const unprocessableResponse = objectResponse(
  ItemSchema,
  'The request violates an item rule (422).',
);

/** 三片端点共用的错误映射：ItemRuleError 与附件校验错误都翻译成稳定的 reason。 */
export function itemApiError(
  error: unknown,
  translate: Translator,
  locale: string,
): ApiError {
  // RS-ITM-011：附件校验（不存在 / 别人的 / 已挂别的单据）按设计收口成
  // 422 ITEM_FILE_INVALID，不能落到框架的 500。
  if (error instanceof DocFileRuleError) {
    return itemApiError(new ItemRuleError('file-invalid', error.code), translate, locale);
  }
  if (!(error instanceof ItemRuleError)) throw error;
  const rule = RULE_STATUS[error.code];
  return new ApiError({
    status: rule.status,
    reason: REASON[error.code],
    domain: 'items',
    message: error.message,
    localizedMessage: {
      locale,
      message: translate(`items.errors.${camelOf(error.code)}`, {
        reason: error.detail ?? '',
        defaultValue: error.message,
      }),
    },
    metadata: error.detail === undefined ? undefined : { reason: error.detail },
    ...(rule.httpStatus === undefined ? {} : { httpStatus: rule.httpStatus }),
    cause: error,
  });
}

export async function authorizeItems(
  context: ItemsContext,
  action: ItemsAction,
): Promise<ItemsDecision> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'items' },
    action,
  });
  if (decision.effect === 'deny') {
    throw new AuthorizationDeniedError(decision);
  }
  return decision;
}

/**
 * POST /items 认 items.create 或 items.manage；返回调用方是否持有 manage（有 manage 才允许
 * 请求体带两个基准价，只有 create 的账号带价格会被 handler 拒绝）。两者都没有时 403。
 */
export async function authorizeItemsCreate(
  context: ItemsContext,
): Promise<{ readonly canManage: boolean }> {
  const manage = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'items' },
    action: 'manage',
  });
  if (manage.effect !== 'deny') return { canManage: true };
  const create = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'items' },
    action: 'create',
  });
  if (create.effect !== 'deny') return { canManage: false };
  throw new AuthorizationDeniedError(manage);
}

export type PriceAction = 'viewPurchasePrice' | 'viewSalesPrice';

/** 价格动作是独立的只读动作；没有就是 false，不抛、不影响 items.view。 */
export async function hasItemsAction(
  context: ItemsContext,
  action: PriceAction,
): Promise<boolean> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'items' },
    action,
  });
  // root 走 unrestricted，判定是 conditional（带数据库字段条件）；与 authorizeItems
  // 一致，只有 deny 才算没有授权，conditional 不能当成拒绝。
  return decision.effect !== 'deny';
}

/** 响应裁列：键没有授权就不出现（不是 null）。授权没有字段这一层，只能靠动作。 */
export function visibleItem(
  row: ItemRecord,
  canPurchase: boolean,
  canSales: boolean,
  canStock = false,
): Record<string, unknown> {
  const {
    basePurchasePrice: _purchase,
    baseSalesPrice: _sales,
    currentStock: _stock,
    stockStatus: _stockStatus,
    ...rest
  } = row;
  return {
    ...rest,
    // RS-SAL-005：订单明细的图片列只读首图，读时从 imageFileIds 派生，不是库列。
    itemImageFileId: row.imageFileIds?.[0] ?? null,
    ...(canPurchase ? { basePurchasePrice: row.basePurchasePrice } : {}),
    ...(canSales ? { baseSalesPrice: row.baseSalesPrice } : {}),
    ...(canStock
      ? { currentStock: row.currentStock ?? 0, stockStatus: row.stockStatus ?? 'normal' }
      : {}),
  };
}

/** 库存列归 inventory:stockView；没有只读返回 false，不抛、不影响 items.view。 */
export async function hasStockView(context: ItemsContext): Promise<boolean> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'inventory' },
    action: 'stockView',
  });
  return decision.effect !== 'deny';
}

/** 往来四段各自的读动作；没有就回 false，端点回空数组而不是 403。 */
export async function hasCompositeAction(
  context: ItemsContext,
  resource: 'purchaseOrders' | 'salesOrders' | 'boms',
  action: 'view' | 'viewPrice',
): Promise<boolean> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: resource },
    action,
  });
  return decision.effect !== 'deny';
}

/** 四个读写端点共用：先取两个价格动作的判定，再裁列。 */
export async function priceVisibility(
  context: ItemsContext,
): Promise<{ readonly canPurchase: boolean; readonly canSales: boolean }> {
  return {
    canPurchase: await hasItemsAction(context, 'viewPurchasePrice'),
    canSales: await hasItemsAction(context, 'viewSalesPrice'),
  };
}

export const withItemErrors = async <T>(
  context: ItemsContext,
  work: () => Promise<T>,
): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    throw itemApiError(
      error,
      getRequestTranslator(context),
      getRequestLocale(context) ?? 'zh-CN',
    );
  }
};

/** 422 的规则错误（不是抛异常的服务层错误）也走同一份映射。 */
export function itemRuleError(
  context: ItemsContext,
  code: ItemRuleCode,
  detail?: string,
): ApiError {
  return itemApiError(
    new ItemRuleError(code, detail),
    getRequestTranslator(context),
    getRequestLocale(context) ?? 'zh-CN',
  );
}

/** PATCH 里出现这个键就是想改编码；编码是发号器发的，不接受就地改。 */
export const IMMUTABLE_KEYS = ['code'] as const;

export function missingItem(
  context: ItemsContext,
  code: ItemRuleCode,
): ApiError {
  return itemRuleError(context, code);
}

/**
 * R-019 的四个物料端点：读给 `items.view`，新建给 `items.create` 或 `items.manage`，
 * 其它写给 `items.manage`，没有删除。
 * 授权在 handler 第一行、进服务之前；非 root 撞码也先得 403。
 */

/** R-079：操作人来自会话；requestId 优先幂等键，缺失取框架请求标识，同一次请求共用。 */
function operationOf(context: ItemsContext): {
  readonly actor: { readonly actorId: string; readonly actorName: string };
  readonly requestId: string;
} {
  const session = context.get('auth');
  const actorId = String(session?.user?.id ?? '');
  return {
    actor: { actorId, actorName: String(session?.user?.name ?? actorId) },
    requestId: context.req.header('Idempotency-Key') ?? getRequestId(context),
  };
}

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes(
  (app) => {
    const router = new Hono<AuthEnv & AuthorizationEnv>();
    const auth = app.container.resolve(authenticationToken);
    const authz = app.container.resolve(authorizationToken);
    const reader = app.container.resolve(itemsReaderToken);
    const mutations = app.container.resolve(itemsMutationsToken);
    const docFiles = app.container.resolve(docFilesToken);
    const database = app.container.resolve(databaseManagerToken);

    for (const base of ['/items', '/items/*']) {
      router.use(base, auth.required(), authz.middleware());
    }

    router.get(
      '/items',
      describeRoute({
        tags: ['Items'],
        summary: 'List materials and products',
        description:
          'Requires items.view. Paginated 20 per page, at most 100; q matches code, name, spec and legacyCode. Filter by status, itemType and categoryCode. `hidden` is false (default, only visible items), true (only hidden items) or all. Sorted by code ascending.',
        operationId: 'listItems',
        responses: {
          '200': objectResponse(ItemListSchema, 'One page of items'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeItems(context, 'view');
        await next();
      },
      apiValidator('query', ItemListQuery),
      async (context) => {
        await authorizeItems(context, 'view');
        const query = context.req.valid('query');
        const visible = await priceVisibility(context);
        const canStock = await hasStockView(context);
        // 库存状况是 currentStock 的派生值，列按 stockView 裁掉了，筛选也不能当探针：
        // 没有库存读授权时剥掉 stockStatus，返回与不带筛选一致的结果。
        const result = await reader.list(
          canStock ? query : { ...query, stockStatus: undefined },
        );
        return context.json({
          items: result.items.map((row) =>
            visibleItem(row, visible.canPurchase, visible.canSales, canStock),
          ),
          total: result.total,
          page: query.page,
          pageSize: query.pageSize,
        });
      },
    );

    router.get(
      '/items/options',
      describeRoute({
        tags: ['Items'],
        summary: 'Narrow item picker for searchable selects',
        description:
          'Requires items.view. Returns only active, not hidden items as id, code, name, spec, unit and the five order-line attributes (brand, manufacturer model, English name, barcode, category code). q matches code, name, spec and barcode (case-insensitive); prices and other columns never enter the response.',
        operationId: 'listItemOptions',
        responses: {
          '200': objectResponse(ItemOptionsSchema, 'One page of narrow items'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeItems(context, 'view');
        await next();
      },
      apiValidator('query', ItemOptionsQuery),
      async (context) => {
        await authorizeItems(context, 'view');
        const query = context.req.valid('query');
        const result = await reader.options(query);
        return context.json({
          ...result,
          page: query.page,
          pageSize: query.pageSize,
        });
      },
    );

    router.get(
      '/items/lookup',
      describeRoute({
        tags: ['Items'],
        summary: 'Look up one item by exact barcode or code for scanning',
        description:
          'Requires items.view. `code` matches a barcode or a code exactly, never fuzzily. Returns only the seven item keys, no prices, stock, customers or suppliers. No match is 404 ITEM_LOOKUP_NOT_FOUND; one code pointing at several items is 422 ITEM_LOOKUP_AMBIGUOUS.',
        operationId: 'lookupItem',
        responses: {
          '200': objectResponse(ItemLookupSchema, 'The item, seven keys only'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '422': unprocessableResponse,
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeItems(context, 'view');
        await next();
      },
      apiValidator('query', ItemLookupQuery),
      async (context) => {
        await authorizeItems(context, 'view');
        const row = await withItemErrors(context, async () =>
          reader.lookup(context.req.valid('query').code),
        );
        if (row === undefined) throw missingItem(context, 'lookup-not-found');
        // 只回七键：基准价、库存、往来信息都不出现在扫码窄读里。
        return context.json({
          item: {
            id: row.id,
            code: row.code,
            name: row.name,
            spec: row.spec,
            unitCode: row.unitCode,
            barcode: row.barcode,
            status: row.status,
          },
        });
      },
    );

    router.get(
      '/items/export',
      describeRoute({
        tags: ['Items'],
        summary: 'Export every item as a UTF-8 CSV for re-import',
        description:
          'Requires items.view. Returns all items in the import-tool column order, ignoring list filters. Price columns appear only for sessions holding the matching price-view action; stock, customer and supplier data are never exported.',
        operationId: 'exportItems',
        responses: {
          '200': {
            description: 'All items as CSV',
            content: { 'text/csv': { schema: { type: 'string' } } },
          },
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeItems(context, 'view');
        await next();
      },
      async (context) => {
        await authorizeItems(context, 'view');
        const visible = await priceVisibility(context);
        const headers = [
          'code', 'legacyCode', 'name', 'spec', 'unitCode', 'categoryCode',
          ...(visible.canPurchase ? ['purchasePrice'] : []),
          ...(visible.canSales ? ['salesPrice'] : []),
          'stockMin', 'stockMax', 'barcode', 'brand', 'manufacturerModel',
          'leadTimeDays', 'note',
        ];
        const lines = [headers.join(',')];
        const size = 100;
        for (let page = 1; ; page += 1) {
          const result = await reader.list({ page, pageSize: size });
          for (const row of result.items) {
            const cells: Readonly<Record<string, string>> = {
              code: row.code,
              legacyCode: row.legacyCode ?? '',
              name: row.name,
              spec: row.spec ?? '',
              unitCode: row.unitCode,
              categoryCode: row.categoryCode ?? '',
              purchasePrice: row.basePurchasePrice === null ? '' : String(row.basePurchasePrice),
              salesPrice: row.baseSalesPrice === null ? '' : String(row.baseSalesPrice),
              stockMin: row.stockMin === null ? '' : String(row.stockMin),
              stockMax: row.stockMax === null ? '' : String(row.stockMax),
              barcode: row.barcode ?? '',
              brand: row.brand ?? '',
              manufacturerModel: row.manufacturerModel ?? '',
              leadTimeDays: row.purchaseLeadDays === null ? '' : String(row.purchaseLeadDays),
              note: row.note ?? '',
            };
            lines.push(headers.map((header) => csvCell(cells[header] ?? '')).join(','));
          }
          if (result.items.length === 0 || page * size >= result.total) break;
        }
        return new Response(`\uFEFF${lines.join('\r\n')}\r\n`, {
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': 'attachment; filename="items.csv"',
          },
        });
      },
    );

    router.get(
      '/items/:id',
      describeRoute({
        tags: ['Items'],
        summary: 'Read one item, including inactive and hidden ones',
        operationId: 'readItem',
        responses: {
          '200': objectResponse(ItemSchema, 'The item'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '500': apiErrorResponse(500),
        },
      }),
      async (context) => {
        await authorizeItems(context, 'view');
        const row = await reader.detail(context.req.param('id'));
        if (row === undefined) throw missingItem(context, 'item-not-found');
        const visible = await priceVisibility(context);
        const canStock = await hasStockView(context);
        // RS-ITM-011：图片按 imageFileIds 的 id 逐个取回，保持数组顺序；附件按 owner 取。
        const knex = await database.connection().client<Knex>();
        const images: DocFileView[] = [];
        for (const fileId of row.imageFileIds ?? []) {
          const file = await docFiles.find(knex, fileId);
          if (file !== undefined) {
            images.push({
              id: file.id, name: file.name, contentType: file.contentType, size: file.size,
              category: file.category,
            });
          }
        }
        const files = await docFiles.filesOf(knex, 'item', row.id);
        return context.json({
          ...visibleItem(row, visible.canPurchase, visible.canSales, canStock),
          images,
          files,
        });
      },
    );

    router.get(
      '/items/:id/relations',
      describeRoute({
        tags: ['Items'],
        summary: 'Read the four relation summaries of one item',
        description:
          'Requires items.view. Each section is filled only when the caller also holds the matching action (purchaseOrders.view / salesOrders.view / inventory.stockView / boms.view); otherwise that section is an empty array, never 403. Summaries carry order numbers, dates, quantities and amounts only; no partner names or contact details.',
        operationId: 'readItemRelations',
        responses: {
          '200': objectResponse(ItemRelationsSchema, 'Four relation summaries'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '500': apiErrorResponse(500),
        },
      }),
      async (context) => {
        await authorizeItems(context, 'view');
        const options = {
          purchases: await hasCompositeAction(context, 'purchaseOrders', 'view'),
          purchasesPrice: await hasCompositeAction(context, 'purchaseOrders', 'viewPrice'),
          sales: await hasCompositeAction(context, 'salesOrders', 'view'),
          salesPrice: await hasCompositeAction(context, 'salesOrders', 'viewPrice'),
          stockTransactions: await hasStockView(context),
          boms: await hasCompositeAction(context, 'boms', 'view'),
        };
        const row = await reader.relations(context.req.param('id'), options);
        if (row === undefined) throw missingItem(context, 'item-not-found');
        return context.json(row);
      },
    );

    router.post(
      '/items',
      describeRoute({
        tags: ['Items'],
        summary: 'Create a material or product',
        description:
          'Requires items.create or items.manage. A caller holding only items.create (without items.manage) must not send basePurchasePrice or baseSalesPrice; doing so is rejected with 422 ITEM_CREATE_PRICE_FORBIDDEN because prices are filled by purchasing or planning. The code is issued by the R-016 code service inside the business transaction (M for material, P for product); a code in the request body is ignored. No delete route exists.',
        operationId: 'createItem',
        responses: {
          '201': objectResponse(ItemSchema, 'The created item'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '409': apiErrorResponse(409),
          '422': unprocessableResponse,
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeItemsCreate(context);
        await next();
      },
      apiValidator('json', CreateItemBody),
      async (context) => {
        const { canManage } = await authorizeItemsCreate(context);
        const body = context.req.valid('json');
        if (
          !canManage &&
          (Object.prototype.hasOwnProperty.call(body, 'basePurchasePrice') ||
            Object.prototype.hasOwnProperty.call(body, 'baseSalesPrice'))
        ) {
          throw itemRuleError(context, 'create-price-forbidden');
        }
        const session = context.get('auth');
        if (session?.user?.id === undefined || session.user.id === null) {
          throw itemRuleError(context, 'invalid-input', 'auth');
        }
        const row = await withItemErrors(context, async () =>
          mutations.create(body, String(session.user.id), undefined, operationOf(context)),
        );
        const visible = await priceVisibility(context);
        return context.json(visibleItem(row, visible.canPurchase, visible.canSales), 201);
      },
    );

    router.patch(
      '/items/:id',
      describeRoute({
        tags: ['Items'],
        summary: 'Update an item (never its code)',
        description:
          'Requires items.manage. At least one editable field is required; a `code` key in the body is rejected with 422 ITEM_CODE_IMMUTABLE. An inactive item must be reactivated first.',
        operationId: 'updateItem',
        responses: {
          '200': objectResponse(ItemSchema, 'The updated item'),
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '422': unprocessableResponse,
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await authorizeItems(context, 'manage');
        await next();
      },
      apiValidator('json', UpdateItemBody),
      async (context) => {
        await authorizeItems(context, 'manage');
        const body = context.req.valid('json');
        const immutable = IMMUTABLE_KEYS.filter((key) =>
          Object.prototype.hasOwnProperty.call(body, key),
        );
        if (immutable.length > 0) {
          throw itemRuleError(context, 'item-code-immutable', immutable.join(', '));
        }
        if (Object.keys(body).length === 0) {
          throw itemRuleError(context, 'empty-patch');
        }
        const op = operationOf(context);
        const row = await withItemErrors(context, async () =>
          mutations.update(context.req.param('id'), body, op.actor.actorId, undefined, op),
        );
        const visible = await priceVisibility(context);
        const canStock = await hasStockView(context);
        return context.json(
          visibleItem(row, visible.canPurchase, visible.canSales, canStock),
        );
      },
    );

    router.post(
      '/items/:id/copy',
      describeRoute({
        tags: ['Items'],
        summary: 'Copy an item with a freshly issued code',
        description:
          'Requires items.manage (the resource write action covering create). Copies fields, issues a new code, and always creates an active item; image ids and attachments are not copied (doc_files has a single owner). Inactive items can be copied. No body is read; a client-supplied code is never accepted.',
        operationId: 'copyItem',
        responses: {
          '201': objectResponse(ItemSchema, 'The copied item'),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '404': apiErrorResponse(404),
          '409': apiErrorResponse(409),
          '500': apiErrorResponse(500),
        },
      }),
      async (context) => {
        await authorizeItems(context, 'manage');
        const session = context.get('auth');
        if (session?.user?.id === undefined || session.user.id === null) {
          throw itemRuleError(context, 'invalid-input', 'auth');
        }
        const row = await withItemErrors(context, async () =>
          mutations.copy(
            context.req.param('id'),
            String(session.user.id),
            undefined,
            operationOf(context),
          ),
        );
        const visible = await priceVisibility(context);
        return context.json(visibleItem(row, visible.canPurchase, visible.canSales), 201);
      },
    );

    return new Hono().route('/', router);
  },
);
