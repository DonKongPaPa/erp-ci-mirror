import type { Application } from '@nocobase/app-server/application';
import {
  databaseManagerToken,
  type DatabaseManager,
} from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';
import type { Knex } from 'knex';

/**
 * R-086 复刻补齐（RS-HOM-001）：首页统计卡的只读合计。无业务表、无迁移。
 * 销售收入 = `incomeRecords` 状态 confirmed 的记录按 incomeDate 区间合计；
 * 采购支出 = `expenseRecords` 状态 confirmed 的记录按 expenseDate 区间合计。
 * 哪一份聚合真的发查询由路由按财务单据的读动作裁剪（2026-12-02 裁决①，
 * 不叠订单价格动作）：没有对应读动作的会话对应金额回 0，不发聚合查询、不泄露行数。
 */

export interface FinanceStatsQuery {
  readonly from?: string;
  readonly to?: string;
}

export interface FinanceStatsGates {
  /** 销售收入这一份聚合是否真的发查询（incomeRecords.view）。 */
  readonly sales: boolean;
  /** 采购支出这一份聚合是否真的发查询（expenses.view）。 */
  readonly purchase: boolean;
}

export interface FinanceStats {
  readonly salesRevenue: number;
  readonly purchaseExpense: number;
  readonly currency: string;
}

/** 项目只有本币 CNY（出口管理与外币按 R071 不做）；单据头的 currencyCode 留空即本币。 */
const BASE_CURRENCY = 'CNY';

/**
 * RS-HOM-007「待办事项」页签的窄行：只回待我处理的审批节点、基准日与超期天数。
 * 其他页签的行语义旧系统没拍到（设计 R-086「待确认」），本轮不自行发明，服务端回空数组。
 */
export interface HomeReminderRow {
  readonly id: string;
  readonly label: string;
  readonly party: string | null;
  readonly date: string;
  readonly overdueDays: number;
  readonly href: string;
}

/** 退货页签的读取闸门：采购与销售退货各按自己的资源授权，不互相借。 */
export interface ReturnReminderGates {
  readonly purchase: boolean;
  readonly sales: boolean;
}

const SHANGHAI_DAY = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});

/** 数据库里既有 date 列也有 timestamptz 列，统一成上海日历日的 YYYY-MM-DD。 */
function dayOf(value: unknown): string | null {
  if (value instanceof Date) return SHANGHAI_DAY.format(value);
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/u.test(value)) return value.slice(0, 10);
  return null;
}

/** 与待办页签同一口径：负数还有几天，0 今天，正数超期。 */
function daysFrom(today: string, date: string): number {
  return Math.round(
    (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000,
  );
}

export class DatabaseHomeStatsReader {
  public constructor(private readonly database: DatabaseManager) {}

  public async taskReminders(userId: string, now: Date): Promise<readonly HomeReminderRow[]> {
    const knex = await this.knex();
    const rows = (await knex('approval_records')
      .select('id', 'node_key', 'due_at')
      .where('assignee_id', userId)
      .where('status', 'pending')
      .whereNotNull('due_at')
      .orderBy('due_at', 'asc')
      .limit(100)) as unknown as readonly {
      id: string;
      node_key: string;
      due_at: string | Date;
    }[];
    const today = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(now);
    const todayMs = Date.parse(`${today}T00:00:00Z`);
    return rows.map((row) => {
      const date = row.due_at instanceof Date
        ? new Intl.DateTimeFormat('sv-SE', {
            timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
          }).format(row.due_at)
        : String(row.due_at).slice(0, 10);
      return {
        id: String(row.id),
        label: row.node_key,
        party: null,
        date,
        overdueDays: Math.round((todayMs - Date.parse(`${date}T00:00:00Z`)) / 86_400_000),
        href: '/approvals/tasks',
      };
    });
  }

  /**
   * RS-HOM-007 生产交付：内部生产单的 demandDate 是项目里唯一的生产交付基准日
   * （设计稿写的 production_orders 表不存在，plannedEndAt 实际挂在工单上）。
   * 未完成且基准日不晚于今天 + days 才进，超期天数为正。
   */
  public async productionReminders(days: number, now: Date): Promise<readonly HomeReminderRow[]> {
    const knex = await this.knex();
    const rows = (await knex('internal_production_orders')
      .select('id', 'doc_no', 'demand_date', 'status')
      .whereNotNull('demand_date')
      .whereNot('status', 'completed')
      .orderBy('demand_date', 'asc')
      .limit(100)) as unknown as readonly {
      id: string;
      doc_no: string;
      demand_date: string | Date;
    }[];
    const today = SHANGHAI_DAY.format(now);
    return rows.flatMap((row) => {
      const date = dayOf(row.demand_date);
      if (date === null) return [];
      const overdueDays = daysFrom(today, date);
      if (overdueDays < -days) return [];
      return [{
        id: String(row.id),
        label: String(row.doc_no),
        party: null,
        date,
        overdueDays,
        // 没有内部生产单详情页；生产交付的落点沿用页签入口的工单列表。
        href: '/work-orders',
      }];
    });
  }

  /** RS-HOM-007 工单：workOrders.plannedEndAt，未完结且落在窗口内才进。 */
  public async workOrderReminders(days: number, now: Date): Promise<readonly HomeReminderRow[]> {
    const knex = await this.knex();
    const rows = (await knex('work_orders')
      .select('id', 'doc_no', 'planned_end_at', 'status')
      .whereNotNull('planned_end_at')
      .whereNotIn('status', ['completed', 'closed'])
      .orderBy('planned_end_at', 'asc')
      .limit(100)) as unknown as readonly {
      id: string;
      doc_no: string;
      planned_end_at: string | Date;
    }[];
    const today = SHANGHAI_DAY.format(now);
    return rows.flatMap((row) => {
      const date = dayOf(row.planned_end_at);
      if (date === null) return [];
      const overdueDays = daysFrom(today, date);
      if (overdueDays < -days) return [];
      return [{
        id: String(row.id),
        label: String(row.doc_no),
        party: null,
        date,
        overdueDays,
        href: `/work-orders/${String(row.id)}`,
      }];
    });
  }

  /**
   * RS-HOM-007 工序：工序没有自己的计划日期列，按父工单的 plannedEndAt 派生；
   * 每道未完工工序一行，父工单未完结且落在窗口内才进，链接到父工单详情。
   */
  public async operationReminders(days: number, now: Date): Promise<readonly HomeReminderRow[]> {
    const knex = await this.knex();
    const rows = (await knex('work_order_operations as op')
      .join('work_orders as wo', 'wo.id', 'op.work_order_id')
      .leftJoin('operations as o', 'o.id', 'op.operation_id')
      .select(
        'op.id as id',
        'op.step_no as step_no',
        'wo.id as work_order_id',
        'wo.doc_no as doc_no',
        'wo.planned_end_at as planned_end_at',
        'o.code as operation_code',
        'o.name as operation_name',
      )
      .whereNotNull('wo.planned_end_at')
      .whereNot('op.status', 'completed')
      .whereNotIn('wo.status', ['completed', 'closed'])
      .orderBy('wo.planned_end_at', 'asc')
      .limit(100)) as unknown as readonly {
      id: string;
      step_no: number;
      work_order_id: string;
      doc_no: string;
      planned_end_at: string | Date;
      operation_code: string | null;
      operation_name: string | null;
    }[];
    const today = SHANGHAI_DAY.format(now);
    return rows.flatMap((row) => {
      const date = dayOf(row.planned_end_at);
      if (date === null) return [];
      const overdueDays = daysFrom(today, date);
      if (overdueDays < -days) return [];
      const operationName = row.operation_name ?? row.operation_code ?? `#${String(row.step_no)}`;
      return [{
        id: String(row.id),
        label: `${String(row.doc_no)} · ${String(operationName)}`,
        party: null,
        date,
        overdueDays,
        href: `/work-orders/${String(row.work_order_id)}`,
      }];
    });
  }

  /**
   * RS-HOM-007 退货：没有到期日，「待处理」按未过账（draft）取，滞留天数按创建日算；
   * 采购与销售各按自己的读授权进查询，没授权的那种不读、不出现在结果里。
   */
  public async returnReminders(
    now: Date,
    gates: ReturnReminderGates,
  ): Promise<readonly HomeReminderRow[]> {
    const types: string[] = [
      ...(gates.purchase ? ['purchase'] : []),
      ...(gates.sales ? ['sales'] : []),
    ];
    if (types.length === 0) return [];
    const knex = await this.knex();
    const rows = (await knex('return_docs')
      .select('id', 'doc_no', 'doc_type', 'created_at', 'status')
      .where('status', 'draft')
      .whereIn('doc_type', types)
      .orderBy('created_at', 'desc')
      .limit(100)) as unknown as readonly {
      id: string;
      doc_no: string;
      doc_type: string;
      created_at: string | Date;
    }[];
    const today = SHANGHAI_DAY.format(now);
    return rows.flatMap((row) => {
      const date = dayOf(row.created_at);
      if (date === null) return [];
      return [{
        id: String(row.id),
        label: String(row.doc_no),
        party: null,
        date,
        overdueDays: daysFrom(today, date),
        href: row.doc_type === 'sales'
          ? `/sales-returns/${String(row.id)}`
          : `/purchase-returns/${String(row.id)}`,
      }];
    });
  }

  public async financeStats(
    query: FinanceStatsQuery,
    gates: FinanceStatsGates,
  ): Promise<FinanceStats> {
    const knex = await this.knex();
    const [salesRevenue, purchaseExpense] = await Promise.all([
      this.sumOf(knex, 'income_records', 'income_date', gates.sales, query, true),
      this.sumOf(knex, 'expense_records', 'expense_date', gates.purchase, query, false),
    ]);
    return { salesRevenue, purchaseExpense, currency: BASE_CURRENCY };
  }

  private async knex(): Promise<Knex> {
    return await this.database.connection().client<Knex>();
  }

  /** 被裁剪掉的那一份不进数据库：没有价格权限就连合计也不查。 */
  private async sumOf(
    knex: Knex,
    table: string,
    dateColumn: string,
    allowed: boolean,
    query: FinanceStatsQuery,
    signedIncome: boolean,
  ): Promise<number> {
    if (!allowed) return 0;
    const base = knex(table)
      .where('status', 'confirmed')
      .modify((builder) => {
        if (query.from !== undefined) void builder.where(dateColumn, '>=', query.from);
        if (query.to !== undefined) void builder.where(dateColumn, '<=', query.to);
      });
    // 收入表的退款行金额存正数，合计时按 is_refund 取负；支出表没有退款。
    const rows = (signedIncome
      ? await base.select(knex.raw(
        'coalesce(sum(case when is_refund then -total_amount else total_amount end), 0) as total',
      ))
      : await base.sum({ total: 'total_amount' })) as unknown as readonly {
      total?: string | number;
    }[];
    return Number(rows[0]?.total ?? 0);
  }
}

export const homeStatsReaderToken: ServiceToken<DatabaseHomeStatsReader> =
  createServiceToken<DatabaseHomeStatsReader>('app/home-stats-reader');

export default class HomeStatsProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.home-stats';

  public override register(): void {
    this.app.container.singleton(homeStatsReaderToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      return new DatabaseHomeStatsReader(database);
    });
  }
}
