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

import { agingTierOf, idleDays, type AgingTier } from '../helpers/aging.js';

/** 批次查询的一行：主键就是现存量表的 (itemId, warehouseId, batchNo)。 */
export interface BatchRow {
  readonly itemId: string;
  readonly warehouseId: string;
  readonly batchNo: string;
  readonly qty: number;
}

/** 呆滞料查询的一行：最近出库日期与天数都读时算，不落库。 */
export interface SlowMovingRow extends BatchRow {
  readonly lastOutboundAt: string | null;
  readonly idleDays: number | null;
  readonly agingTier: AgingTier | null;
}

export interface PageQuery {
  readonly page: number;
  readonly pageSize: number;
}
export interface BatchQuery extends PageQuery {
  readonly itemId?: string;
  readonly warehouseId?: string;
  readonly batchNo?: string;
  /** 带时区的 ISO 串；按流水时刻筛，含端点。 */
  readonly from?: string;
  readonly to?: string;
  /** 库存数量精确匹配（旧系统「库存数量」筛选的可核语义）。 */
  readonly qty?: number;
}
export interface SlowMovingQuery extends PageQuery {
  readonly itemId?: string;
  readonly warehouseId?: string;
  /** 物品类目 id，服务端换算成 items.category_code。 */
  readonly categoryId?: string;
  readonly qty?: number;
  readonly agingTier?: AgingTier;
}
export interface Page<T> {
  readonly items: readonly T[];
  readonly total: number;
}

export interface StockReports {
  listBatches(query: BatchQuery): Promise<Page<BatchRow>>;
  listSlowMoving(query: SlowMovingQuery): Promise<Page<SlowMovingRow>>;
}

export const stockReportsToken: ServiceToken<StockReports> =
  createServiceToken<StockReports>('app/stock-reports');

interface BalanceRow {
  item_id: string;
  warehouse_id: string;
  batch_no: string;
  qty: string | number;
}
interface LastOutboundRow {
  item_id: string;
  warehouse_id: string;
  batch_no: string;
  last_outbound_at: string | Date | null;
}
interface ItemCategoryRow {
  id: string;
  category_code: string | null;
}
interface CategoryRow {
  code: string;
}

const keyOf = (itemId: string, warehouseId: string, batchNo: string): string =>
  `${itemId}\u0000${warehouseId}\u0000${batchNo}`;

function pageOf<T>(rows: readonly T[], query: PageQuery): Page<T> {
  return {
    items: rows.slice((query.page - 1) * query.pageSize, query.page * query.pageSize),
    total: rows.length,
  };
}

/**
 * RS-INV-029 / 030 的只读查询：零表结构变更，数据都在 stock_balances 与 stock_transactions。
 * 分页先按全量结果在服务端裁；MVP 数量级下够用，量大时再改成 SQL 分页（不在此片范围）。
 */
export class DatabaseStockReports implements StockReports {
  public constructor(private readonly database: DatabaseManager) {}

  private async knex(): Promise<Knex> {
    return await this.database.connection().client<Knex>();
  }

  public async listBatches(query: BatchQuery): Promise<Page<BatchRow>> {
    const knex = await this.knex();
    const balances = (await knex<BalanceRow>('stock_balances')
      .select('item_id', 'warehouse_id', 'batch_no', 'qty')
      .modify((builder) => {
        if (query.itemId !== undefined) void builder.where('item_id', query.itemId);
        if (query.warehouseId !== undefined) void builder.where('warehouse_id', query.warehouseId);
        if (query.batchNo !== undefined && query.batchNo !== '') {
          void builder.where('batch_no', query.batchNo);
        }
        if (query.qty !== undefined) void builder.where('qty', query.qty);
      })
      .orderBy('item_id', 'asc')
      .orderBy('warehouse_id', 'asc')
      .orderBy('batch_no', 'asc')) as BalanceRow[];

    let rows: readonly BalanceRow[] = balances;
    if (query.from !== undefined || query.to !== undefined) {
      const transactions = (await knex('stock_transactions')
        .select('item_id', 'warehouse_id', 'batch_no')
        .modify((builder) => {
          // 批次查询的日期范围是出库日期（数据基础里没有生产 / 到期日期列）。
          void builder.where('qty_delta', '<', 0);
          if (query.from !== undefined) void builder.where('at', '>=', query.from);
          if (query.to !== undefined) void builder.where('at', '<=', query.to);
        })) as unknown as BalanceRow[];
      const active = new Set(
        transactions.map((row) => keyOf(row.item_id, row.warehouse_id, row.batch_no)),
      );
      rows = rows.filter((row) => active.has(keyOf(row.item_id, row.warehouse_id, row.batch_no)));
    }
    return pageOf(
      rows.map((row) => ({
        itemId: row.item_id,
        warehouseId: row.warehouse_id,
        batchNo: row.batch_no,
        qty: Number(row.qty),
      })),
      query,
    );
  }

  public async listSlowMoving(query: SlowMovingQuery): Promise<Page<SlowMovingRow>> {
    const knex = await this.knex();
    const balances = (await knex('stock_balances')
      .select('item_id', 'warehouse_id', 'batch_no', 'qty')
      .modify((builder) => {
        if (query.itemId !== undefined) void builder.where('item_id', query.itemId);
        if (query.warehouseId !== undefined) void builder.where('warehouse_id', query.warehouseId);
        if (query.qty !== undefined) void builder.where('qty', query.qty);
      })) as unknown as BalanceRow[];
    const lastOutbounds = (await knex<LastOutboundRow>('stock_transactions')
      .select('item_id', 'warehouse_id', 'batch_no')
      .select(knex.raw('max(at) as last_outbound_at'))
      .where('qty_delta', '<', 0)
      .groupBy('item_id', 'warehouse_id', 'batch_no')) as unknown as LastOutboundRow[];
    const lastOf = new Map(
      lastOutbounds.map((row) => [
        keyOf(row.item_id, row.warehouse_id, row.batch_no),
        row.last_outbound_at,
      ] as const),
    );

    // 类目筛选项要按 items.category_code 匹配；categoryId 是类目表 id，先换编码。
    let wantedCategory: string | null | undefined;
    const itemCategories = new Map<string, string | null>();
    if (query.categoryId !== undefined) {
      const category = (await knex('item_categories')
        .select('code').where('id', query.categoryId).first()) as unknown as CategoryRow | undefined;
      wantedCategory = category?.code ?? null;
      const items = (await knex('items')
        .select('id', 'category_code')) as unknown as ItemCategoryRow[];
      for (const item of items) itemCategories.set(item.id, item.category_code);
    }

    const today = new Date();
    const rows: SlowMovingRow[] = [];
    for (const balance of balances) {
      const key = keyOf(balance.item_id, balance.warehouse_id, balance.batch_no);
      const at = lastOf.get(key) ?? null;
      const days = at === null ? null : idleDays(at, today);
      const tier = agingTierOf(days);
      if (query.agingTier !== undefined && tier !== query.agingTier) continue;
      if (wantedCategory !== undefined && itemCategories.get(balance.item_id) !== wantedCategory) continue;
      rows.push({
        itemId: balance.item_id,
        warehouseId: balance.warehouse_id,
        batchNo: balance.batch_no,
        qty: Number(balance.qty),
        lastOutboundAt: at === null ? null : new Date(at).toISOString(),
        idleDays: days,
        agingTier: tier,
      });
    }
    rows.sort((a, b) =>
      a.itemId.localeCompare(b.itemId) ||
      a.warehouseId.localeCompare(b.warehouseId) ||
      a.batchNo.localeCompare(b.batchNo));
    return pageOf(rows, query);
  }
}

export default class StockReportsProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.stock-reports';

  public override register(): void {
    this.app.container.singleton(stockReportsToken, () =>
      new DatabaseStockReports(this.app.container.resolve(databaseManagerToken)));
  }
}
