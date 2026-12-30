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
  ApiError,
  apiErrorResponse,
  apiValidator,
  defineApiRoutes,
  describeRoute,
  resolver,
  type AppApiRouteContribution,
} from '@nocobase/app-server/router';
import { Hono, type Context } from 'hono';

import {
  homeStatsReaderToken,
  type HomeReminderRow,
} from '../providers/home-stats.js';
import {
  orderLedgerToken,
  type PurchaseReminderRow,
  type ReminderRow,
} from '../providers/order-ledger.js';
import {
  FinanceStatsQuery,
  FinanceStatsSchema,
  HomeRemindersQuery,
  HomeRemindersSchema,
} from './home-schemas.js';

/**
 * R-086 复刻补齐（RS-HOM-001）：首页统计端点，只读、无表。
 * 授权只看财务单据的读动作（2026-12-02 裁决①）：两份读（incomeRecords.view、
 * expenses.view）都没有的会话 403，不往下走；销售收入与采购支出分别按持有的那份读
 * 计算，不叠订单价格动作。响应只有合计与币种，没有明细、单价、备注、人员联系方式。
 */
type HomeContext = Context<AuthEnv & AuthorizationEnv>;

/**
 * RS-HOM-007：查询串校验之前的前置授权评估。这里只按未校验的 tab 选资源评估一次，
 * 不读任何内容、不做最终裁决；真正的放行/空数组在处理函数里按已校验的参数决定。
 */
async function preauthorizeReminderTab(
  context: HomeContext,
  next: () => Promise<void>,
): Promise<void> {
  const tab = context.req.query('tab');
  if (tab === 'tasks') await may(context, 'approval', 'review');
  if (tab === 'delivery') {
    await may(context, 'salesOrders', 'ledgerView');
    await may(context, 'purchaseOrders', 'ledgerView');
  }
  if (tab === 'production') await may(context, 'internalProductionOrders', 'view');
  if (tab === 'workOrders' || tab === 'operations') {
    await may(context, 'workOrders', 'view');
  }
  if (tab === 'returns') {
    await mayReadReturns(context, 'purchaseReturns');
    await mayReadReturns(context, 'salesReturns');
  }
  await next();
}

async function may(
  context: HomeContext,
  resource: string,
  action: string,
): Promise<boolean> {
  const decision = await context.get('authz').authorize({
    resource: { type: 'composite', id: resource },
    action,
  });
  return decision.effect !== 'deny';
}

/**
 * 退货单的读授权：采购 / 销售持 view 读全部，仓管只有 postView 窄读待过账的草稿。
 * D-218：退还提醒只列待过账（draft）的单，仓管的 postView 与它的口径一致，不能只认 view。
 */
async function mayReadReturns(
  context: HomeContext,
  resource: 'purchaseReturns' | 'salesReturns',
): Promise<boolean> {
  return (await may(context, resource, 'view')) ||
    (await may(context, resource, 'postView'));
}

export const apiRoutes: AppApiRouteContribution<Application> = defineApiRoutes(
  (app) => {
    const router = new Hono<AuthEnv & AuthorizationEnv>();
    const auth = app.container.resolve(authenticationToken);
    const authz = app.container.resolve(authorizationToken);
    const reader = app.container.resolve(homeStatsReaderToken);
    const ledger = app.container.resolve(orderLedgerToken);

    router.use('/home/finance-stats', auth.required(), authz.middleware());
    router.use('/home/reminders', auth.required(), authz.middleware());

    router.get(
      '/home/finance-stats',
      describeRoute({
        tags: ['Home'],
        summary: 'Read the sales revenue and purchase expense totals',
        description:
          'Requires incomeRecords.view or expenses.view (403 with neither). The sales revenue total additionally requires incomeRecords.view and the purchase expense total expenses.view (2026-12-02 ruling: the stats show confirmed finance-document totals, so no order price action is involved). Only totals and the currency are returned.',
        operationId: 'readFinanceStats',
        responses: {
          '200': {
            description: 'The totals within the requested date range',
            content: { 'application/json': { schema: resolver(FinanceStatsSchema) } },
          },
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      // 先授权后读内容：两份 finance 读都没有的会话在解析查询参数之前就 403。
      async (context, next) => {
        const income = await may(context, 'incomeRecords', 'view');
        const expense = await may(context, 'expenses', 'view');
        if (!income && !expense) {
          throw new ApiError({
            status: 'PERMISSION_DENIED',
            reason: 'FINANCE_STATS_FORBIDDEN',
            domain: 'financeStats',
            message:
              'Finance read authorization on income records or expenses is required.',
          });
        }
        await next();
      },
      apiValidator('query', FinanceStatsQuery),
      // 2026-12-02 裁决①：统计卡展示的是「已确认财务单据的合计」，与订单价格敏感度
      // 不同 —— 哪份合计能不能查，只看对应财务单据的读动作，不再叠 viewPrice。
      async (context) => {
        const income = await may(context, 'incomeRecords', 'view');
        const expense = await may(context, 'expenses', 'view');
        const query = context.req.valid('query');
        return context.json(
          await reader.financeStats(query, { sales: income, purchase: expense }),
        );
      },
    );

    /**
     * R-086 复刻补齐（RS-HOM-007）：八个提醒页签的窄读端点。
     * 每个来源各自授权，没授权的那一份回空数组，不借别的资源的授权；
     * 只回编号、名称、对方、基准日、超期天数与详情页链接，没有明细、单价、备注与联系方式。
     * 生产交付 / 工单 / 工序 / 退货接真实数据源，分别按自己的资源授权；口径按主会话裁决：
     * 基准日不晚于今天 + days，未完结才算提醒。工序没有计划日期列，按父工单的计划结束时间
     * 派生，授权沿用工单的查看权。临期 / 到期没有合同证照资质类到期日主数据 ——
     * 这两页签显式回 noDataSource，不与「今天没数据」混同。
     */
    router.get(
      '/home/reminders',
      describeRoute({
        tags: ['Home'],
        summary: 'Read one of the eight home reminder tabs',
        operationId: 'listHomeReminders',
        responses: {
          '200': {
            description: 'The rows of the requested tab, empty when the source has no data or authorization',
            content: { 'application/json': { schema: resolver(HomeRemindersSchema) } },
          },
          '400': apiErrorResponse(400),
          '401': apiErrorResponse(401),
          '403': apiErrorResponse(403),
          '500': apiErrorResponse(500),
        },
      }),
      async (context, next) => {
        await preauthorizeReminderTab(context, next);
      },
      apiValidator('query', HomeRemindersQuery),
      async (context) => {
        const { tab, days } = context.req.valid('query');
        const session = context.get('auth');
        const userId = session?.user.id ?? '';
        if (tab === 'delivery') {
          const sales = await may(context, 'salesOrders', 'ledgerView');
          const purchase = await may(context, 'purchaseOrders', 'ledgerView');
          const base = { days, limit: 100 };
          const [overdueSales, upcomingSales, overduePurchase, upcomingPurchase] =
            await Promise.all([
              sales ? ledger.reminders({ ...base, scope: 'overdue' }) : null,
              sales ? ledger.reminders({ ...base, scope: 'upcoming' }) : null,
              purchase ? ledger.purchaseReminders({ ...base, scope: 'overdue' }) : null,
              purchase ? ledger.purchaseReminders({ ...base, scope: 'upcoming' }) : null,
            ]);
          const toRow = (row: ReminderRow | PurchaseReminderRow): HomeReminderRow => {
            if ('supplier' in row) {
              return {
                id: row.purchaseOrderId,
                label: row.orderNo,
                party: row.supplier,
                date: row.baselineDate,
                overdueDays: row.overdueDays,
                href: `/purchase-orders/${row.purchaseOrderId}`,
              };
            }
            return {
              id: row.salesOrderId,
              label: row.orderNo,
              party: row.customer?.name ?? null,
              date: row.baselineDate,
              overdueDays: row.overdueDays,
              href: `/sales-orders/${row.salesOrderId}`,
            };
          };
          const items = [
            ...(overdueSales?.items ?? []).map(toRow),
            ...(upcomingSales?.items ?? []).map(toRow),
            ...(overduePurchase?.items ?? []).map(toRow),
            ...(upcomingPurchase?.items ?? []).map(toRow),
          ];
          return context.json({ items, total: items.length });
        }
        if (tab === 'tasks') {
          const canReview = await may(context, 'approval', 'review');
          if (!canReview || userId === '') return context.json({ items: [], total: 0 });
          const rows = await reader.taskReminders(userId, new Date());
          const items = rows.filter((row) => row.overdueDays >= -days);
          return context.json({ items, total: items.length });
        }
        // 没有口径所需的数据源：显式标记，前端不把「没有这种数据」画成「今天没数据」。
        if (tab === 'expiring' || tab === 'expired') {
          return context.json({ items: [], total: 0, noDataSource: true });
        }
        if (tab === 'production') {
          if (!(await may(context, 'internalProductionOrders', 'view'))) {
            return context.json({ items: [], total: 0, noDataSource: false });
          }
          const items = await reader.productionReminders(days, new Date());
          return context.json({ items, total: items.length, noDataSource: false });
        }
        if (tab === 'workOrders') {
          if (!(await may(context, 'workOrders', 'view'))) {
            return context.json({ items: [], total: 0, noDataSource: false });
          }
          const items = await reader.workOrderReminders(days, new Date());
          return context.json({ items, total: items.length, noDataSource: false });
        }
        if (tab === 'operations') {
          if (!(await may(context, 'workOrders', 'view'))) {
            return context.json({ items: [], total: 0, noDataSource: false });
          }
          const items = await reader.operationReminders(days, new Date());
          return context.json({ items, total: items.length, noDataSource: false });
        }
        if (tab === 'returns') {
          const purchase = await mayReadReturns(context, 'purchaseReturns');
          const sales = await mayReadReturns(context, 'salesReturns');
          const items = await reader.returnReminders(new Date(), { purchase, sales });
          return context.json({ items, total: items.length, noDataSource: false });
        }
        return context.json({ items: [], total: 0, noDataSource: false });
      },
    );

    return new Hono().route('/', router);
  },
);
