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

/** R-091：两个只读端点的唯一聚合实现。只读现表，不落快照，Node 里不逐行查库。 */

export type DashboardDimension = 'workCenter' | 'operation' | 'shift' | 'item';
export const DASHBOARD_DIMENSIONS: readonly DashboardDimension[] = [
  'workCenter', 'operation', 'shift', 'item',
];

export interface BoardQuery {
  readonly status?: string;
  readonly workCenterId?: string;
  readonly salesOrderId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly page: number;
  readonly pageSize: number;
}
export interface StatQuery {
  readonly dimension: DashboardDimension;
  readonly from: string;
  readonly to: string;
  readonly workCenterId?: string;
  readonly page: number;
  readonly pageSize: number;
}
export interface ProductBrief {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unitCode: string;
}
export interface BoardRow {
  readonly workOrderId: string;
  readonly docNo: string;
  readonly product: ProductBrief;
  readonly salesOrderNo: string | null;
  readonly status: string;
  readonly planQty: number;
  readonly goodQty: number;
  readonly badQty: number;
  readonly progressPct: number;
  readonly workCenterName: string | null;
}
export interface StatRow {
  readonly key: string;
  readonly label: string;
  readonly outputQty: number;
  readonly goodQty: number;
  readonly badQty: number;
  readonly goodRate: number;
  readonly hours: number;
}
export interface DashboardPage<T> {
  readonly items: readonly T[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}
/** 工单进度板磁贴：按全部筛选结果汇总，只含数量，不含金额、客户与人员。 */
export interface BoardTotals {
  readonly planQty: number;
  readonly goodQty: number;
  readonly badQty: number;
  readonly orders: number;
}
export interface BoardPage extends DashboardPage<BoardRow> {
  readonly totals: BoardTotals;
}
export interface ProductionDashboardReader {
  board(query: BoardQuery): Promise<BoardPage>;
  stats(query: StatQuery): Promise<DashboardPage<StatRow>>;
}

interface BoardRaw {
  work_order_id: string; doc_no: string; product_id: string;
  product_code: string | null; product_name: string | null;
  product_spec: string | null; unit_code: string | null;
  sales_order_id: string | null; sales_order_no: string | null;
  status: string; plan_qty: string | number;
  good: string | number; bad: string | number; work_center_name: string | null;
}
interface StatRaw {
  key: string | null; label: string | null;
  output_qty: string | number; good: string | number;
  bad: string | number; hours: string | number;
}

const num = (value: unknown): number => Number(value ?? 0);
const text = (value: unknown): string =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';

/** 只给日期不给时间时，to 取当天末端，否则当天 00:00 之后的行会被漏掉。 */
const upperBound = (value: string): string =>
  /^\d{4}-\d{2}-\d{2}$/u.test(value) ? `${value}T23:59:59.999Z` : value;

type Binding = string | number;

function rowsOf<T>(result: unknown): readonly T[] {
  const value = result as { rows?: readonly T[] } | readonly T[];
  if (Array.isArray(value)) return value as readonly T[];
  return (value as { rows?: readonly T[] }).rows ?? [];
}

const DIMENSION_COLUMNS: Readonly<Record<DashboardDimension, readonly [string, string]>> = {
  workCenter: ["coalesce(o.default_work_center_id, '')", "coalesce(wc.name, '')"],
  operation: ["coalesce(woop.operation_id, '')", "coalesce(o.name, '')"],
  shift: ["coalesce(t.shift_id, '')", "coalesce(s.title, '')"],
  item: ["coalesce(wo.product_id, '')", "coalesce(i.name, '')"],
};

export class DatabaseProductionDashboard implements ProductionDashboardReader {
  public constructor(private readonly database: DatabaseManager) {}

  private async knex(): Promise<Knex> {
    return await this.database.connection().client<Knex>();
  }

  async board(query: BoardQuery): Promise<BoardPage> {
    const knex = await this.knex();
    const conditions: string[] = [];
    const bindings: Binding[] = [];
    if (query.status !== undefined) {
      conditions.push('wo.status = ?');
      bindings.push(query.status);
    }
    if (query.salesOrderId !== undefined) {
      conditions.push('wo.sales_order_id = ?');
      bindings.push(query.salesOrderId);
    }
    if (query.from !== undefined) {
      conditions.push('wo.created_at >= ?');
      bindings.push(query.from);
    }
    if (query.to !== undefined) {
      conditions.push('wo.created_at <= ?');
      bindings.push(upperBound(query.to));
    }
    if (query.workCenterId !== undefined) {
      conditions.push(`exists (
        select 1 from work_order_operations op
        join operations o on o.id = op.operation_id
        where op.work_order_id = wo.id and o.default_work_center_id = ?)`);
      bindings.push(query.workCenterId);
    }
    const where = conditions.length === 0 ? '' : `where ${conditions.join(' and ')}`;
    const source = `from work_orders wo
      left join items i on i.id = wo.product_id
      left join sales_orders so on so.id = wo.sales_order_id
      left join (
        select work_order_id,
               coalesce(sum(good_qty), 0) as good,
               coalesce(sum(bad_qty), 0) as bad
        from work_reports where status = 'posted' group by work_order_id
      ) t on t.work_order_id = wo.id
      ${where}`;
    const count = rowsOf<{ count: string | number }>(
      await knex.raw(`select count(*)::int as count ${source}`, bindings),
    )[0];
    // 磁贴用全部筛选结果，不受分页影响；只汇总数量，不碰金额/客户/人员列。
    const totalsRow = rowsOf<{
      plan_qty: string | number; good: string | number; bad: string | number;
    }>(await knex.raw(
      `select coalesce(sum(wo.plan_qty), 0) as plan_qty,
              coalesce(sum(coalesce(t.good, 0)), 0) as good,
              coalesce(sum(coalesce(t.bad, 0)), 0) as bad
       ${source}`,
      bindings,
    ))[0];
    const rows = rowsOf<BoardRaw>(await knex.raw(
      `select wo.id as work_order_id, wo.doc_no as doc_no, wo.product_id as product_id,
              i.code as product_code, i.name as product_name, i.spec as product_spec,
              i.unit_code as unit_code, wo.sales_order_id as sales_order_id,
              so.order_no as sales_order_no,
              wo.status as status, wo.plan_qty as plan_qty,
              coalesce(t.good, 0) as good, coalesce(t.bad, 0) as bad,
              (select wc.name from work_order_operations op
                 join operations o on o.id = op.operation_id
                 left join work_centers wc on wc.id = o.default_work_center_id
               where op.work_order_id = wo.id order by op.step_no asc limit 1) as work_center_name
       ${source}
       order by wo.created_at asc, wo.id asc limit ? offset ?`,
      [...bindings, query.pageSize, (query.page - 1) * query.pageSize],
    ));
    return {
      items: rows.map((row): BoardRow => {
        const goodQty = num(row.good);
        const badQty = num(row.bad);
        const planQty = num(row.plan_qty);
        return {
          workOrderId: row.work_order_id, docNo: row.doc_no,
          product: {
            id: row.product_id, code: text(row.product_code),
            name: text(row.product_name), spec: row.product_spec ?? null,
            unitCode: text(row.unit_code),
          },
          // 回销售订单单号；查不到（没有关联或订单已不存在）回 null，不回 ID。
          salesOrderNo: row.sales_order_no ?? null,
          status: row.status, planQty, goodQty, badQty,
          progressPct: planQty === 0 ? 0 : (goodQty + badQty) / planQty,
          workCenterName: row.work_center_name ?? null,
        };
      }),
      total: num(count?.count), page: query.page, pageSize: query.pageSize,
      totals: {
        planQty: num(totalsRow?.plan_qty),
        goodQty: num(totalsRow?.good),
        badQty: num(totalsRow?.bad),
        orders: num(count?.count),
      },
    };
  }

  async stats(query: StatQuery): Promise<DashboardPage<StatRow>> {
    const knex = await this.knex();
    const [keyColumn, labelColumn] = DIMENSION_COLUMNS[query.dimension];
    const filter = query.workCenterId === undefined ? '' : 'and o.default_work_center_id = ?';
    const filterBindings = query.workCenterId === undefined ? [] : [query.workCenterId];
    // 每张报工先按 (工序行, 班次) 汇总；工时按工序行单独求和后除以该工序产能，
    // 再在最外层按维度汇合——同一工序的多条报工不会因为分属两个班次被重复除。
    const grouped = `select ${keyColumn} as key, ${labelColumn} as label,
             coalesce(sum(t.good + t.bad), 0) as output_qty,
             coalesce(sum(t.good), 0) as good,
             coalesce(sum(t.bad), 0) as bad,
             coalesce(sum(h.hours), 0) as hours
      from report_totals t
      join work_order_operations woop on woop.id = t.operation_row_id
      join work_orders wo on wo.id = woop.work_order_id
      left join operations o on o.id = woop.operation_id
      left join work_centers wc on wc.id = o.default_work_center_id
      left join shifts s on s.id = t.shift_id
      left join items i on i.id = wo.product_id
      left join operation_hours h on h.operation_row_id = t.operation_row_id
      where 1 = 1 ${filter}
      group by 1, 2`;
    const withSql = `with report_totals as (
        select r.work_order_operation_id as operation_row_id,
               r.shift_id as shift_id,
               coalesce(sum(r.good_qty), 0) as good,
               coalesce(sum(r.bad_qty), 0) as bad
        from work_reports r
        where r.status = 'posted' and r.reported_at >= ? and r.reported_at <= ?
        group by r.work_order_operation_id, r.shift_id
      ), operation_hours as (
        select t.operation_row_id,
               case when o.unit_hourly_capacity is null or o.unit_hourly_capacity = 0
                    then 0 else sum(t.good) / o.unit_hourly_capacity end as hours
        from report_totals t
        join work_order_operations woop on woop.id = t.operation_row_id
        left join operations o on o.id = woop.operation_id
        group by t.operation_row_id, o.unit_hourly_capacity
      ) `;
    const bindings: Binding[] = [query.from, upperBound(query.to), ...filterBindings];
    const count = rowsOf<{ count: string | number }>(await knex.raw(
      `${withSql} select count(*)::int as count from (${grouped}) as grouped`, bindings,
    ))[0];
    const rows = rowsOf<StatRaw>(await knex.raw(
      `${withSql} ${grouped} order by 1 asc limit ? offset ?`,
      [...bindings, query.pageSize, (query.page - 1) * query.pageSize],
    ));
    return {
      items: rows.map((row): StatRow => {
        const goodQty = num(row.good);
        const badQty = num(row.bad);
        return {
          key: text(row.key), label: text(row.label),
          outputQty: num(row.output_qty), goodQty, badQty,
          goodRate: goodQty + badQty === 0 ? 0 : goodQty / (goodQty + badQty),
          hours: num(row.hours),
        };
      }),
      total: num(count?.count), page: query.page, pageSize: query.pageSize,
    };
  }
}

export const productionDashboardToken: ServiceToken<ProductionDashboardReader> =
  createServiceToken<ProductionDashboardReader>('app/production-dashboard');

export default class ProductionDashboardProvider extends ServiceProvider<Application> {
  public readonly name = 'app.production-dashboard';

  public override register(): void {
    this.app.container.singleton(productionDashboardToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      return new DatabaseProductionDashboard(database);
    });
  }
}
