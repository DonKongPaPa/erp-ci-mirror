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
  getRequestId,
  defineApiRoutes,
  describeRoute,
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

import {
  InspectionListQuery,
  CreateInspectionBody,
  FqcReceivableQuery,
  InspectionOperationRefSchema,
  InspectionReferenceSchema,
  OrderOptionsQuery,
  ReceivableQuery,
  SourceOptionsQuery,
  UpdateInspectionBody,
} from './iqc-schemas.js';
import { VoidReasonBody } from './schemas.js';
import { DocFileRuleError } from '../providers/doc-files.js';
import { toLineFieldViolations } from '../providers/line-violations.js';
import {
  IqcRuleError,
  inspectionMutationsToken,
  inspectionReaderToken,
  type InspectionScene,
  type IqcRuleCode,
} from '../providers/iqc.js';

/**
 * R-070 IQC：七个端点。先授权、后取内容：无授权的发非法业务值也是 403。
 * 没有删除路由，作废走状态。仓管只有 receiveView 的窄读，不拿详情。
 */
type IqcAction = 'view' | 'create' | 'update' | 'complete' | 'void' | 'receiveView' | 'fqcReceiveView';
type IqcContext = Context<AuthEnv & AuthorizationEnv>;
type IqcDecision = AuthorizationDecision<CompositeResourceConditions>;

const RULE_STATUS: Readonly<
  Record<IqcRuleCode, { readonly status: ApiErrorStatus; readonly httpStatus?: 422 }>
> = {
  'iqc-not-found': { status: 'NOT_FOUND' },
  'iqc-not-pending': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'iqc-duplicate-item': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'iqc-qty-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'iqc-received-exceed': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'iqc-not-releasable': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'iqc-releasable-exceed': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'iqc-order-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'iqc-person-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'item-not-found': { status: 'NOT_FOUND' },
  'item-inactive': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'document-not-found': { status: 'NOT_FOUND' },
  'inspection-not-found': { status: 'NOT_FOUND' },
  'inspection-not-pending': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'inspection-not-completed': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'inspection-referenced': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'inspection-source-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'inspection-verdict-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'inspection-releasable-exceed': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'fqc-not-releasable': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'fqc-releasable-exceed': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'fqc-received-exceed': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'oqc-not-releasable': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'oqc-releasable-exceed': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
};

const RULE_REASON: Readonly<Record<IqcRuleCode, string>> = {
  'iqc-not-found': 'IQC_NOT_FOUND',
  'iqc-not-pending': 'IQC_NOT_PENDING',
  'iqc-duplicate-item': 'IQC_DUPLICATE_ITEM',
  'iqc-qty-invalid': 'IQC_QTY_INVALID',
  'iqc-received-exceed': 'IQC_RECEIVED_EXCEED',
  'iqc-not-releasable': 'IQC_NOT_RELEASABLE',
  'iqc-releasable-exceed': 'IQC_RELEASABLE_EXCEED',
  'iqc-order-invalid': 'IQC_ORDER_INVALID',
  'iqc-person-invalid': 'IQC_PERSON_INVALID',
  'item-not-found': 'ITEM_NOT_FOUND',
  'item-inactive': 'ITEM_INACTIVE',
  'document-not-found': 'FILE_NOT_FOUND',
  'inspection-not-found': 'INSPECTION_NOT_FOUND',
  'inspection-not-pending': 'INSPECTION_NOT_PENDING',
  'inspection-not-completed': 'INSPECTION_NOT_COMPLETED',
  'inspection-referenced': 'INSPECTION_REFERENCED',
  'inspection-source-invalid': 'INSPECTION_SOURCE_INVALID',
  'inspection-verdict-invalid': 'INSPECTION_VERDICT_INVALID',
  'inspection-releasable-exceed': 'INSPECTION_RELEASABLE_EXCEED',
  'fqc-not-releasable': 'FQC_NOT_RELEASABLE',
  'fqc-releasable-exceed': 'FQC_RELEASABLE_EXCEED',
  'fqc-received-exceed': 'FQC_RECEIVED_EXCEED',
  'oqc-not-releasable': 'OQC_NOT_RELEASABLE',
  'oqc-releasable-exceed': 'OQC_RELEASABLE_EXCEED',
};

const camelOf = (code: IqcRuleCode): string =>
  code.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase());

const person = z.object({ userId: z.string(), name: z.string() });
const supplier = z.object({ id: z.string(), code: z.string(), name: z.string() });
const order = z.object({ id: z.string(), orderNo: z.string(), orderDate: z.string() });
const item = z.object({
  id: z.string(), code: z.string(), name: z.string(),
  spec: z.string().nullable(), unitCode: z.string(),
});
const source = z.object({ id: z.string(), docNo: z.string(), status: z.string() });
const line = z.object({
  id: z.string(), itemId: z.string(), item,
  purchaseQty: z.number(), workOrderOperationId: z.string().nullable(),
  sourceLineId: z.string().nullable(), inspectionTypeCode: z.string(),
  receivedQty: z.number(), inspectionQty: z.number(), qualifiedQty: z.number(),
  unqualifiedQty: z.number(), releasableQty: z.number(), returnQty: z.number(),
  samplingQty: z.number(), samplingQualifiedQty: z.number(),
  lossQty: z.number(), retainedQty: z.number(), note: z.string().nullable(),
});
const summary = z.object({
  id: z.string(), docNo: z.string(), inspectionDate: z.string(),
  scene: z.enum(['iqc', 'ipqc', 'fqc', 'oqc', 'free']), sourceId: z.string().nullable(),
  verdict: z.enum(['pass', 'fail']).nullable(),
  status: z.enum(['pending', 'passed', 'partial', 'failed', 'void']),
  purchaseOrder: order.nullable(), workOrder: source.nullable(), stockDoc: source.nullable(),
  supplier: supplier.nullable(), inspector: person.nullable(),
  remark: z.string(), createdAt: z.string(), updatedAt: z.string(),
});
// 列表专属回包：物品概要与新建人读时联表算，详情与写端点沿用原形状。
const itemSummary = z.object({
  code: z.string(), name: z.string(), spec: z.string().nullable(), unitCode: z.string(),
});
const listItem = summary.extend({
  itemSummary: z.array(itemSummary),
  createdBy: person.nullable(),
});
const InspectionSchema = summary.extend({
  lines: z.array(line),
  files: z.array(z.object({
    id: z.string(), name: z.string(), contentType: z.string(), size: z.number(),
  })),
});
// 详情专属回包：列表与其它写端点沿用原形状，只有这里多两段摘要。
const InspectionDetailSchema = InspectionSchema.extend({
  workOrderOperation: InspectionOperationRefSchema.nullable(),
  referencedBy: z.array(InspectionReferenceSchema),
});
const InspectionListSchema = z.object({
  items: z.array(listItem), total: z.number(), page: z.number(), pageSize: z.number(),
});
const receivableLine = z.object({
  inspectionLineId: z.string(), itemId: z.string(), warehouseId: z.string(),
  batchNo: z.string(), releasableQty: z.number(), remainQty: z.number(),
});
const ReceivableSchema = z.object({
  id: z.string(), docNo: z.string(), inspectionDate: z.string(),
  status: z.enum(['passed', 'partial']), purchaseOrderId: z.string(),
  lines: z.array(receivableLine),
});
const ReceivableListSchema = z.object({
  items: z.array(ReceivableSchema), total: z.number(), page: z.number(),
  pageSize: z.number(),
});
// R-070 加片二：FQC 可入库窄读，没有 remark / inspector / price 等键。
const FqcReceivableLineSchema = z.object({
  inspectionLineId: z.string(), itemId: z.string(), warehouseId: z.string(),
  batchNo: z.string(), releasableQty: z.number(), remainQty: z.number(),
});
const FqcReceivableSchema = z.object({
  id: z.string(), docNo: z.string(), inspectionDate: z.string(),
  status: z.enum(['passed', 'partial']), sourceId: z.string(),
  workOrderId: z.string().nullable(), lines: z.array(FqcReceivableLineSchema),
});
const FqcReceivableListSchema = z.object({
  items: z.array(FqcReceivableSchema), total: z.number(), page: z.number(),
  pageSize: z.number(),
});
// 页面片新增：新建检验单的选单数据源，窄形状，只回可检订单行。
const orderOptionLine = z.object({
  itemId: z.string(), item, purchaseQty: z.number(), receivedRemainQty: z.number(),
});
const OrderOptionSchema = z.object({
  id: z.string(), orderNo: z.string(), orderDate: z.string(),
  supplier: supplier.nullable(), lines: z.array(orderOptionLine),
});
const OrderOptionsListSchema = z.object({
  items: z.array(OrderOptionSchema), total: z.number(), page: z.number(),
  pageSize: z.number(),
});
// 新建检验单的来源单据窄读：三张表各认单所需的最小集，不含金额、联系人与地址。
const sourceOptionList = (item: z.ZodTypeAny) => z.object({
  items: z.array(item), total: z.number(), page: z.number(), pageSize: z.number(),
});
const WorkOrderSourceSchema = z.object({
  id: z.string(), docNo: z.string(),
  product: z.object({ code: z.string(), name: z.string() }),
  status: z.string(),
});
const ProductionReceiptSourceSchema = z.object({
  id: z.string(), docNo: z.string(), docDate: z.string(), warehouseName: z.string(),
});
const SalesIssueSourceSchema = z.object({
  id: z.string(), docNo: z.string(), docDate: z.string(), customerName: z.string().nullable(),
});

const objectResponse = (schema: Parameters<typeof resolver>[0], description: string) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});
const unprocessable = objectResponse(InspectionSchema, 'The request violates an IQC rule (422).');

export function iqcApiError(
  error: unknown,
  translate: Translator,
  locale: string,
): ApiError {
  if (error instanceof DocFileRuleError) {
    const status = error.code === 'file-not-found' ? 'NOT_FOUND'
      : error.code === 'file-unavailable' ? 'FAILED_PRECONDITION' : 'INVALID_ARGUMENT';
    throw new ApiError({
      status,
      reason: error.code === 'file-not-found' ? 'FILE_NOT_FOUND'
        : error.code === 'file-unavailable' ? 'FILE_UNAVAILABLE' : 'FILE_TOO_MANY',
      domain: 'docFiles',
      message: error.message,
      ...(status === 'FAILED_PRECONDITION' ? { httpStatus: 422 as const } : {}),
      cause: error,
    });
  }
  if (!(error instanceof IqcRuleError)) throw error;
  const rule = RULE_STATUS[error.code];
  return new ApiError({
    status: rule.status,
    reason: RULE_REASON[error.code],
    domain: 'inspectionOrders',
    message: error.message,
    localizedMessage: {
      locale,
      message: translate(`iqc.errors.${camelOf(error.code)}`, {
        reason: error.detail ?? '',
        defaultValue: error.message,
      }),
    },
    fieldViolations: toLineFieldViolations(
      error.violations,
      error.message,
      RULE_REASON[error.code],
    ),
    metadata: error.detail === undefined ? undefined : { reason: error.detail },
    ...(rule.httpStatus === undefined ? {} : { httpStatus: rule.httpStatus }),
    cause: error,
  });
}

async function authorizeIqc(
  context: IqcContext,
  action: IqcAction,
): Promise<IqcDecision> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: 'inspectionOrders' },
    action,
  });
  if (decision.effect === 'deny') throw new AuthorizationDeniedError(decision);
  return decision;
}

/** R-079 ⑥a：姓名快照与请求标识只从会话/请求头取，和参数一起交给服务层。 */
function actorOf(context: IqcContext): {
  readonly id: string; readonly name: string; readonly requestId: string;
} {
  const session = context.get('auth');
  if (session === null) {
    throw new ApiError({
      status: 'UNAUTHENTICATED', reason: 'AUTHENTICATION_REQUIRED',
      domain: 'inspectionOrders', message: 'An authenticated user is required.',
    });
  }
  return {
    id: String(session.user.id),
    name: String(session.user.name ?? session.user.id),
    requestId: context.req.header('Idempotency-Key')?.trim() || getRequestId(context),
  };
}

const withMappedErrors = async <T>(
  context: IqcContext,
  work: () => Promise<T>,
): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    throw iqcApiError(
      error,
      getRequestTranslator(context),
      getRequestLocale(context) ?? 'zh-CN',
    );
  }
};

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes((app) => {
  const router = new Hono<AuthEnv & AuthorizationEnv>();
  const auth = app.container.resolve(authenticationToken);
  const authz = app.container.resolve(authorizationToken);
  const reader = app.container.resolve(inspectionReaderToken);
  const mutations = app.container.resolve(inspectionMutationsToken);

  /**
   * view 是同一动作：采购只应看到 IQC 场景的行，车间看 IPQC，质量看全部。
   * 通过请求身份实际生效的权限集判断，有质量或车间授权就看全部，root 直通；
   * 只有采购这类「仅 IQC」授权时把查询收窄到 iqc，详情越界回 404。
   */
  const visibleScenes = async (
    context: IqcContext,
  ): Promise<readonly InspectionScene[] | undefined> => {
    const identity = context.get('authz').identity;
    const sets = await authz.permissionSets.getEffective({
      principal: identity.principal,
      subjects: identity.subjects,
    });
    if (sets.some((set) => authz.permissionSets.protection(set.key)?.unrestricted === true)) {
      return undefined;
    }
    const keys = new Set(sets.map((set) => set.key));
    if (['quality_inspector', 'quality_manager', 'production'].some((key) => keys.has(key))) {
      return undefined;
    }
    return ['iqc'];
  };

  for (const base of ['/inspections', '/inspections/*']) {
    router.use(base, auth.required(), authz.middleware());
  }

  // 先授权后读内容：在 zod 校验之前按方法/路径判定动作，无授权的发非法业务值也是 403。
  for (const base of ['/inspections', '/inspections/*']) {
    router.use(base, async (context, next) => {
      const pathname = new URL(context.req.url).pathname;
      const method = context.req.method;
      const action: IqcAction | undefined =
        pathname.endsWith('/receivable-options') ? 'receiveView'
          : pathname.endsWith('/receivable-for-production') ? 'fqcReceiveView'
            // 选来源单据 = 建检验单的能力；不能用别的岗位的读动作。
            // 路由挂在 /api 下，因此按后缀精确匹配，不依赖挂载前缀。
            : /\/inspections\/source-(?:work-orders|fqc-work-orders|production-receipts|sales-issues)$/u.test(pathname)
              ? 'create'
              : method === 'GET' ? 'view'
            : method === 'PATCH' ? 'update'
              : pathname.endsWith('/complete') ? 'complete'
                : pathname.endsWith('/void') ? 'void'
                  : pathname.endsWith('/revoke-complete') ? 'void'
                    : method === 'POST' ? 'create'
                      : undefined;
      if (action !== undefined) {
        const decision = await context.get('authz').authorize({
          resource: { type: 'composite', id: 'inspectionOrders' },
          action,
        });
        if (decision.effect === 'deny') throw new AuthorizationDeniedError(decision);
      }
      await next();
    });
  }

  router.get(
    '/inspections/receivable-options',
    describeRoute({
      tags: ['Inspections'],
      summary: 'List releasable purchase inspections for warehouse receipts',
      operationId: 'listReleasableInspections',
      responses: {
        '200': objectResponse(ReceivableListSchema, 'One page of releasable inspections'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorizeIqc(context, 'receiveView');
      await next();
    },
    apiValidator('query', ReceivableQuery),
    async (context) => {
      await authorizeIqc(context, 'receiveView');
      const query = context.req.valid('query');
      const result = await reader.receivable(query);
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  // 页面片新增，静态段先于 /inspections/:id 注册。授权走通用的 GET → view：
  // 质量岗与采购本来就有 view，仓管只有 receiveView 拿不到，授权范围不变。
  router.get(
    '/inspections/order-options',
    describeRoute({
      tags: ['Inspections'],
      summary: 'List purchasable orders with lines to inspect',
      operationId: 'listInspectionOrderOptions',
      responses: {
        '200': objectResponse(OrderOptionsListSchema, 'One page of orders to inspect'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorizeIqc(context, 'view');
      await next();
    },
    apiValidator('query', OrderOptionsQuery),
    async (context) => {
      await authorizeIqc(context, 'view');
      const query = context.req.valid('query');
      const result = await reader.orderOptions(query);
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  // 加片二：FQC 可入库窄读。静态段先于 /inspections/:id；只给仓管与 root。
  router.get(
    '/inspections/receivable-for-production',
    describeRoute({
      tags: ['Inspections'],
      summary: 'List releasable FQC inspections for production receipts',
      operationId: 'listReleasableFqcInspections',
      responses: {
        '200': objectResponse(FqcReceivableListSchema, 'One page of releasable FQC inspections'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorizeIqc(context, 'fqcReceiveView');
      await next();
    },
    apiValidator('query', FqcReceivableQuery),
    async (context) => {
      await authorizeIqc(context, 'fqcReceiveView');
      const query = context.req.valid('query');
      const result = await reader.fqcReceivable(query);
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  // 来源单据窄读：授权 = 建检验单；静态段先于 /inspections/:id 注册。
  router.get(
    '/inspections/source-work-orders',
    describeRoute({
      tags: ['Inspections'],
      summary: 'List online or completed work orders as IPQC sources',
      operationId: 'listIpqcSourceWorkOrders',
      responses: {
        '200': objectResponse(sourceOptionList(WorkOrderSourceSchema), 'One page of work order options'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorizeIqc(context, 'create');
      await next();
    },
    apiValidator('query', SourceOptionsQuery),
    async (context) => {
      await authorizeIqc(context, 'create');
      const query = context.req.valid('query');
      const result = await reader.sourceWorkOrders(query);
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  // R-099：FQC 新来源——末道工序已有过账报工的工单。静态段先于 /inspections/:id。
  router.get(
    '/inspections/source-fqc-work-orders',
    describeRoute({
      tags: ['Inspections'],
      summary: 'List work orders with a posted last-operation report as FQC sources',
      operationId: 'listFqcSourceWorkOrders',
      responses: {
        '200': objectResponse(sourceOptionList(WorkOrderSourceSchema), 'One page of work order options'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorizeIqc(context, 'create');
      await next();
    },
    apiValidator('query', SourceOptionsQuery),
    async (context) => {
      await authorizeIqc(context, 'create');
      const query = context.req.valid('query');
      const result = await reader.sourceFqcWorkOrders(query);
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  router.get(
    '/inspections/source-production-receipts',
    describeRoute({
      tags: ['Inspections'],
      summary: 'List posted production receipts as FQC sources',
      operationId: 'listFqcSourceProductionReceipts',
      responses: {
        '200': objectResponse(sourceOptionList(ProductionReceiptSourceSchema), 'One page of receipt options'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorizeIqc(context, 'create');
      await next();
    },
    apiValidator('query', SourceOptionsQuery),
    async (context) => {
      await authorizeIqc(context, 'create');
      const query = context.req.valid('query');
      const result = await reader.sourceProductionReceipts(query);
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  router.get(
    '/inspections/source-sales-issues',
    describeRoute({
      tags: ['Inspections'],
      summary: 'List posted sales issues as OQC sources',
      operationId: 'listOqcSourceSalesIssues',
      responses: {
        '200': objectResponse(sourceOptionList(SalesIssueSourceSchema), 'One page of sales issue options'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorizeIqc(context, 'create');
      await next();
    },
    apiValidator('query', SourceOptionsQuery),
    async (context) => {
      await authorizeIqc(context, 'create');
      const query = context.req.valid('query');
      const result = await reader.sourceSalesIssues(query);
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  router.get(
    '/inspections',
    describeRoute({
      tags: ['Inspections'],
      summary: 'List purchase inspections',
      operationId: 'listInspections',
      responses: {
        '200': objectResponse(InspectionListSchema, 'One page of inspections'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403), '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorizeIqc(context, 'view');
      await next();
    },
    apiValidator('query', InspectionListQuery),
    async (context) => {
      await authorizeIqc(context, 'view');
      const { status, ...rest } = context.req.valid('query');
      // 线上的 status 是逗号多值；服务层的键是 statuses。
      const query = status === undefined ? rest : { ...rest, statuses: status };
      const result = await reader.list(query, await visibleScenes(context));
      return context.json({ ...result, page: query.page, pageSize: query.pageSize });
    },
  );

  router.get(
    '/inspections/:id',
    describeRoute({
      tags: ['Inspections'],
      summary: 'Read one inspection with its lines',
      operationId: 'readInspection',
      responses: {
        '200': objectResponse(InspectionDetailSchema, 'The inspection with lines'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '500': apiErrorResponse(500),
      },
    }),
    async (context) => {
      await authorizeIqc(context, 'view');
      const row = await reader.detail(context.req.param('id'), await visibleScenes(context));
      if (row === undefined) {
        throw iqcApiError(
          new IqcRuleError('iqc-not-found'),
          getRequestTranslator(context),
          getRequestLocale(context) ?? 'zh-CN',
        );
      }
      return context.json(row);
    },
  );

  router.post(
    '/inspections',
    describeRoute({
      tags: ['Inspections'],
      summary: 'Create a pending purchase inspection',
      operationId: 'createInspection',
      responses: {
        '201': objectResponse(InspectionSchema, 'The created inspection'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorizeIqc(context, 'create');
      await next();
    },
    apiValidator('json', CreateInspectionBody),
    async (context) => {
      await authorizeIqc(context, 'create');
      const row = await withMappedErrors(context, async () =>
        mutations.create(context.req.valid('json'), actorOf(context)),
      );
      return context.json(row, 201);
    },
  );

  router.patch(
    '/inspections/:id',
    describeRoute({
      tags: ['Inspections'],
      summary: 'Replace the lines of a pending inspection',
      operationId: 'updateInspection',
      responses: {
        '200': objectResponse(InspectionSchema, 'The updated inspection'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '404': apiErrorResponse(404),
        '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorizeIqc(context, 'update');
      await next();
    },
    apiValidator('json', UpdateInspectionBody),
    async (context) => {
      await authorizeIqc(context, 'update');
      const row = await withMappedErrors(context, async () =>
        mutations.update(context.req.param('id'), context.req.valid('json'), actorOf(context)),
      );
      return context.json(row);
    },
  );

  router.post(
    '/inspections/:id/complete',
    describeRoute({
      tags: ['Inspections'],
      summary: 'Complete an inspection and compute the derived quantities',
      operationId: 'completeInspection',
      responses: {
        '200': objectResponse(InspectionSchema, 'The completed inspection'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context) => {
      await authorizeIqc(context, 'complete');
      const row = await withMappedErrors(context, async () =>
        mutations.complete(context.req.param('id'), actorOf(context)),
      );
      return context.json(row);
    },
  );

  router.post(
    '/inspections/:id/revoke-complete',
    describeRoute({
      tags: ['Inspections'],
      summary: 'Revoke completion of a completed inspection and return it to pending',
      operationId: 'revokeCompleteInspection',
      responses: {
        '200': objectResponse(InspectionSchema, 'The inspection returned to pending'),
        '400': apiErrorResponse(400), '401': apiErrorResponse(401),
        '403': apiErrorResponse(403), '404': apiErrorResponse(404),
        '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorizeIqc(context, 'void');
      await next();
    },
    apiValidator('json', VoidReasonBody),
    async (context) => {
      await authorizeIqc(context, 'void');
      const row = await withMappedErrors(context, async () =>
        mutations.revokeComplete(
          context.req.param('id'), actorOf(context), context.req.valid('json').reason,
        ),
      );
      return context.json(row);
    },
  );

  router.post(
    '/inspections/:id/void',
    describeRoute({
      tags: ['Inspections'],
      summary: 'Void a pending inspection',
      operationId: 'voidInspection',
      responses: {
        '200': objectResponse(InspectionSchema, 'The voided inspection'),
        '401': apiErrorResponse(401), '403': apiErrorResponse(403),
        '404': apiErrorResponse(404), '422': unprocessable, '500': apiErrorResponse(500),
      },
    }),
    async (context, next) => {
      await authorizeIqc(context, 'void');
      await next();
    },
    apiValidator('json', VoidReasonBody),
    async (context) => {
      await authorizeIqc(context, 'void');
      const row = await withMappedErrors(context, async () =>
        mutations.void(context.req.param('id'), actorOf(context), context.req.valid('json').reason),
      );
      return context.json(row);
    },
  );

  return new Hono().route('/', router);
});
