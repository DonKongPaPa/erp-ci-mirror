import type { Application } from '@nocobase/app-server/application';
import { databaseManagerToken, type DatabaseManager } from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';
import type { Knex } from 'knex';

import { bomExploderToken, type BomExploder } from './bom-explode.js';
import { BomRuleError } from './boms.js';
import { dateOnly, todayOnly } from '../helpers/date-only.js';

/**
 * R-020 复刻补齐第二批：库存明细查询表（RS-INV-027）。
 *
 * 按物品一行，六类口径全部读时算，不落任何占用列：
 * - 库存数量：stock_balances 按物品求和（全部仓库、全部批次）；
 * - 销售占用 / 采购在途：订单行数量 − 已出库 / 已入库数量，口径同销2 / 采2 跟踪表，负数按 0；
 * - 生产占用：未完工工单的 应领 − 已领。应领 = 工单计划数量 × 锁定 BOM 展开一层的用量，
 *   已领 = 已过账领料单数量 − 已过账退料单数量；
 * - 在产：未完工工单的 计划数量 − 已过账完工入库数量，不小于 0；
 * - 可用 = 库存 − 销售占用 − 生产占用（负数照实回）；预计可用 = 可用 + 采购在途；
 * - 参考金额 = 库存数量 × 基准采购价（R-105 定案前的临时口径），基准采购价为空时不回。
 * 价格三键由路由按会话的动作裁掉，这里只管算。
 */
export interface StockDetailQuery {
  readonly q?: string;
  readonly categoryId?: string;
  readonly warehouseId?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface StockDetailRow {
  readonly item: {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly spec: string | null;
    readonly unitCode: string;
    readonly barcode: string | null;
    readonly categoryCode: string | null;
  };
  readonly qty: number;
  readonly salesOccupiedQty: number;
  readonly productionOccupiedQty: number;
  readonly availableQty: number;
  readonly purchaseInTransitQty: number;
  readonly productionQty: number;
  readonly projectedAvailableQty: number;
  readonly basePurchasePrice?: number | null;
  readonly baseSalesPrice?: number | null;
  readonly referenceAmount?: number;
  readonly byWarehouse: readonly { readonly warehouse: { readonly id: string; readonly name: string }; readonly qty: number }[];
}

export interface StockDetailPage {
  readonly items: readonly StockDetailRow[];
  readonly total: number;
}

export interface StockDetailReader {
  list(
    query: StockDetailQuery,
    price: { readonly purchase: boolean; readonly sales: boolean },
  ): Promise<StockDetailPage>;
}

export const stockDetailToken: ServiceToken<StockDetailReader> =
  createServiceToken<StockDetailReader>('app/stock-detail');

interface ItemRow {
  id: string;
  code: string;
  name: string;
  spec: string | null;
  unit_code: string;
  barcode: string | null;
  category_code: string | null;
  base_purchase_price: string | number | null;
  base_sales_price: string | number | null;
}
interface SumRow {
  item_id: string;
  qty: string | number;
}
interface WorkOrderRow {
  id: string;
  product_id: string;
  plan_qty: string | number;
  demand_date: Date | string | null;
}
interface WorkOrderSumRow {
  work_order_id: string;
  item_id: string;
  qty: string | number;
}

/** 未完工且未取消的工单：已完工、已关闭的都不算占用与在产。 */
const OPEN_WORK_ORDER_STATUSES = ['completed', 'closed'] as const;

const num = (value: unknown): number => Number(value ?? 0);
const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;
const positive = (value: number): number => Math.max(0, value);

/** knex 的 groupBy + sum 结果类型不带 sum 出来的别名；按查询点声明的行类型收一下。 */
const aggregateRows = <T>(rows: readonly unknown[]): T[] => rows as T[];

const today = (): string => todayOnly();
const dayOf = (value: Date | string | null): string | undefined =>
  value === null ? undefined : dateOnly(value);

async function countOf(base: Knex.QueryBuilder): Promise<number> {
  const row = (await base.clone().clear('select').count('* as count').first()) as
    | { count?: string | number }
    | undefined;
  return Number(row?.count ?? 0);
}

export class DatabaseStockDetailReader implements StockDetailReader {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly exploder: BomExploder,
  ) {}

  private async knex(): Promise<Knex> {
    return await this.database.connection().client<Knex>();
  }

  public async list(
    query: StockDetailQuery,
    price: { readonly purchase: boolean; readonly sales: boolean },
  ): Promise<StockDetailPage> {
    const knex = await this.knex();
    const base = knex<ItemRow>('items').modify((builder) => {
      if (query.q !== undefined && query.q !== '') {
        void builder.where((search) => {
          search
            .whereILike('items.code', `%${query.q}%`)
            .orWhereILike('items.name', `%${query.q}%`)
            .orWhereILike('items.barcode', `%${query.q}%`);
        });
      }
      if (query.categoryId !== undefined) {
        // 类目按 id 筛；items 上存的是类目编码。
        void builder.whereRaw(
          'items.category_code = (select code from item_categories where id = ?)',
          [query.categoryId],
        );
      }
      if (query.warehouseId !== undefined) {
        // 只回在该仓有库存或占用的物品。
        const warehouseId = query.warehouseId;
        void builder.where((scoped) => {
          scoped
            .whereExists((stock) => {
              void stock
                .select(knex.raw('1'))
                .from('stock_balances')
                .whereRaw('stock_balances.item_id = items.id')
                .where('stock_balances.warehouse_id', warehouseId)
                .whereNot('stock_balances.qty', 0);
            })
            .orWhereExists((issue) => {
              void issue
                .select(knex.raw('1'))
                .from('production_issue_lines as l')
                .join('production_issue_docs as d', 'd.id', 'l.issue_id')
                .whereRaw('l.item_id = items.id')
                .where('d.status', 'posted')
                .whereRaw('coalesce(l.warehouse_id, d.warehouse_id) = ?', [warehouseId]);
            });
        });
      }
    });
    const total = await countOf(base);
    const items = (await base
      .clone()
      .select(
        'id', 'code', 'name', 'spec', 'unit_code', 'barcode', 'category_code',
        'base_purchase_price', 'base_sales_price',
      )
      .orderBy('code', 'asc')
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize)) as ItemRow[];
    const itemIds = items.map((item) => item.id);

    const [balances, salesOccupied, purchaseInTransit, production] = await Promise.all([
      this.balancesByWarehouse(knex, itemIds),
      this.pendingOf(knex, 'sales_order_lines', 'shipped_qty', itemIds),
      this.pendingOf(knex, 'purchase_order_lines', 'received_qty', itemIds),
      this.productionOf(knex, itemIds),
    ]);

    const warehouseIds = [...new Set(
      [...balances.values()].flat().map(([warehouseId]) => warehouseId),
    )];
    const warehouseRows = warehouseIds.length === 0
      ? []
      : await knex<{ id: string; name: string }>('warehouses')
        .whereIn('id', warehouseIds).select('id', 'name');
    const warehouseNames = new Map(warehouseRows.map((warehouse) => [warehouse.id, warehouse.name]));
    const rows: StockDetailRow[] = items.map((item) => {
      // 各仓库按仓名排序，同一页里仓库列的次序才稳定。
      const byWarehouse = [...(balances.get(item.id) ?? [])]
        .sort(([left], [right]) =>
          (warehouseNames.get(left) ?? left).localeCompare(warehouseNames.get(right) ?? right))
        .map(([warehouseId, qty]) => ({
          warehouse: { id: warehouseId, name: warehouseNames.get(warehouseId) ?? warehouseId },
          qty,
        }));
      const qty = round4(byWarehouse.reduce((sum, entry) => sum + entry.qty, 0));
      const salesOccupiedQty = salesOccupied.get(item.id) ?? 0;
      const productionOccupiedQty = production.occupied.get(item.id) ?? 0;
      const purchaseInTransitQty = purchaseInTransit.get(item.id) ?? 0;
      const productionQty = production.inProgress.get(item.id) ?? 0;
      const availableQty = round4(qty - salesOccupiedQty - productionOccupiedQty);
      const basePurchasePrice = item.base_purchase_price === null ? null : num(item.base_purchase_price);
      return {
        item: {
          id: item.id,
          code: item.code,
          name: item.name,
          spec: item.spec,
          unitCode: item.unit_code,
          barcode: item.barcode,
          categoryCode: item.category_code,
        },
        qty,
        salesOccupiedQty,
        productionOccupiedQty,
        availableQty,
        purchaseInTransitQty,
        productionQty,
        projectedAvailableQty: round4(availableQty + purchaseInTransitQty),
        ...(price.purchase
          ? {
            basePurchasePrice,
            // 基准采购价为空时金额算不出来，键不出现、不回 0 冒充真实金额。
            ...(basePurchasePrice === null ? {} : { referenceAmount: round4(qty * basePurchasePrice) }),
          }
          : {}),
        ...(price.sales ? { baseSalesPrice: item.base_sales_price === null ? null : num(item.base_sales_price) } : {}),
        byWarehouse,
      };
    });
    return { items: rows, total };
  }

  /** 库存数量按物品、仓库求和；数量为 0 的组合不回。 */
  private async balancesByWarehouse(
    knex: Knex, itemIds: readonly string[],
  ): Promise<Map<string, [string, number][]>> {
    const result = new Map<string, [string, number][]>();
    if (itemIds.length === 0) return result;
    const rows = aggregateRows<SumRow & { warehouse_id: string }>(
      await knex<SumRow & { warehouse_id: string }>('stock_balances')
        .whereIn('item_id', [...itemIds])
        .whereNot('qty', 0)
        .groupBy('item_id', 'warehouse_id')
        .select('item_id', 'warehouse_id')
        .sum('qty as qty'),
    );
    for (const row of rows) {
      const list = result.get(row.item_id) ?? [];
      list.push([row.warehouse_id, num(row.qty)]);
      result.set(row.item_id, list);
    }
    return result;
  }

  /** 未出库 / 未入库数量：订单行数量 − 已完成数量，同一物品多行相加，每行负数按 0。 */
  private async pendingOf(
    knex: Knex,
    table: 'sales_order_lines' | 'purchase_order_lines',
    doneColumn: 'shipped_qty' | 'received_qty',
    itemIds: readonly string[],
  ): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (itemIds.length === 0) return result;
    // 订单口径（裁决：宁可少报）：草稿与已取消的订单行不算占用 / 在途。
    const header = table === 'sales_order_lines' ? 'sales_orders' : 'purchase_orders';
    const rows = aggregateRows<SumRow>(
      await knex<SumRow>(table)
        .join(header, `${header}.id`, `${table}.order_id`)
        .whereNotIn(`${header}.status`, ['draft', 'cancelled'])
        .whereIn(`${table}.item_id`, [...itemIds])
        .groupBy(`${table}.item_id`)
        .select(`${table}.item_id`, knex.raw(`sum(greatest(0, ${table}.qty - ${table}.${doneColumn})) as qty`)),
    );
    for (const row of rows) result.set(row.item_id, round4(num(row.qty)));
    return result;
  }

  /**
   * 生产占用与在产。未完工工单逐张展开锁定的 BOM 一层取应领；没有生效 BOM 的工单算不出应领，
   * 按「数量只少算」不计入（不拿实领量倒推需求）。
   */
  private async productionOf(
    knex: Knex, itemIds: readonly string[],
  ): Promise<{ occupied: Map<string, number>; inProgress: Map<string, number> }> {
    const occupied = new Map<string, number>();
    const inProgress = new Map<string, number>();
    if (itemIds.length === 0) return { occupied, inProgress };
    const wanted = new Set(itemIds);
    const workOrders = await knex<WorkOrderRow>('work_orders')
      .whereNotIn('status', [...OPEN_WORK_ORDER_STATUSES]);
    if (workOrders.length === 0) return { occupied, inProgress };
    const ids = workOrders.map((order) => order.id);
    const add = (map: Map<string, number>, itemId: string, qty: number): void => {
      if (!wanted.has(itemId)) return;
      map.set(itemId, round4((map.get(itemId) ?? 0) + qty));
    };

    const issued = new Map<string, number>();
    const issuedRows = aggregateRows<WorkOrderSumRow>(
      await knex<WorkOrderSumRow>('production_issue_lines as l')
        .join('production_issue_docs as d', 'd.id', 'l.issue_id')
        .where('d.status', 'posted')
        .whereIn('d.work_order_id', ids)
        .groupBy('d.work_order_id', 'l.item_id')
        .select('d.work_order_id', 'l.item_id')
        .sum('l.qty as qty'),
    );
    const returnedRows = aggregateRows<WorkOrderSumRow>(
      await knex<WorkOrderSumRow>('material_return_lines as l')
        .join('material_return_docs as d', 'd.id', 'l.return_id')
        .where('d.status', 'posted')
        .whereIn('d.work_order_id', ids)
        .groupBy('d.work_order_id', 'l.item_id')
        .select('d.work_order_id', 'l.item_id')
        .sum('l.qty as qty'),
    );
    // 已领 = 已过账领料 − 已过账退料（退回仓库的不算领走）。
    for (const [rowsOf, sign] of [[issuedRows, 1], [returnedRows, -1]] as const) {
      for (const row of rowsOf) {
        const key = `${row.work_order_id}\u0000${row.item_id}`;
        issued.set(key, num(issued.get(key) ?? 0) + sign * num(row.qty));
      }
    }
    const received = new Map<string, number>();
    const receivedRows = aggregateRows<SumRow & { work_order_id: string }>(
      await knex<SumRow & { work_order_id: string }>('stock_doc_lines as l')
        .join('stock_docs as d', 'd.id', 'l.doc_id')
        .join('work_orders as wo', 'wo.id', 'd.work_order_id')
        .where('d.status', 'posted')
        .where('d.reason', 'production_receipt')
        .whereIn('d.work_order_id', ids)
        // 在产只扣工单自己的产品：同工单下别的产品的入库不算。
        .whereRaw('l.item_id = wo.product_id')
        .groupBy('d.work_order_id')
        .select('d.work_order_id')
        .sum('l.qty as qty'),
    );
    for (const row of receivedRows) received.set(row.work_order_id, num(row.qty));

    for (const order of workOrders) {
      const planQty = num(order.plan_qty);
      add(inProgress, order.product_id, positive(planQty - (received.get(order.id) ?? 0)));
      let nodes: readonly { itemId: string; effectiveQty: number }[];
      try {
        nodes = (await this.exploder.explode(
          order.product_id, dayOf(order.demand_date) ?? today(), 1, false,
        )).nodes;
      } catch (error) {
        if (error instanceof BomRuleError) continue;
        throw error;
      }
      const required = new Map<string, number>();
      for (const node of nodes) {
        required.set(node.itemId, (required.get(node.itemId) ?? 0) + num(node.effectiveQty));
      }
      for (const [itemId, perUnit] of required) {
        const drawn = issued.get(`${order.id}\u0000${itemId}`) ?? 0;
        add(occupied, itemId, positive(round4(planQty * perUnit - drawn)));
      }
    }
    return { occupied, inProgress };
  }
}

export default class StockDetailProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.stock-detail';

  public override register(): void {
    this.app.container.singleton(stockDetailToken, () => {
      return new DatabaseStockDetailReader(
        this.app.container.resolve(databaseManagerToken),
        this.app.container.resolve(bomExploderToken),
      );
    });
  }
}
