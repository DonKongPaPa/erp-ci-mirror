import type { ApiClient } from '@nocobase/app-client';
import type { EntityPage } from '#components/erp/list-state';

/** 一行现存量，与 R-020 的 `Balance` 逐列对应：物料、仓库、批号一个组合一行。 */
export interface Balance {
  readonly itemId: string;
  readonly warehouseId: string;
  readonly batchNo: string;
  readonly qty: number;
  readonly openingCost?: number | null;
  readonly openingCostCurrency?: string | null;
}

/** 一行流水，与 R-020 的 `Transaction` 逐列对应。入库为正、出库为负。 */
export interface Transaction {
  readonly id: string;
  readonly docId: string;
  readonly docLineId: string;
  readonly docNo: string;
  readonly itemId: string;
  readonly warehouseId: string;
  readonly batchNo: string;
  readonly qtyDelta: number;
  readonly balanceAfter: number;
  readonly at: string;
  readonly byUserId: string;
}

/**
 * 库存明细查询的一行（R-020 复刻补齐第二批）：按物品一行，六类口径读时算。
 * 两个基准价与参考金额只在会话持物品的价格动作时出现，键不出现、不是 null（基准价本身可为 null）。
 */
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
  /** 库存数量：全部仓库、全部批次求和。 */
  readonly qty: number;
  readonly salesOccupiedQty: number;
  readonly productionOccupiedQty: number;
  /** 可用 = 库存 − 销售占用 − 生产占用；可以是负数。 */
  readonly availableQty: number;
  readonly purchaseInTransitQty: number;
  readonly productionQty: number;
  /** 预计可用 = 可用 + 采购在途。 */
  readonly projectedAvailableQty: number;
  readonly basePurchasePrice?: number | null;
  readonly baseSalesPrice?: number | null;
  /** 参考金额 = 库存数量 × 基准采购价；基准采购价为空时不出现。 */
  readonly referenceAmount?: number;
  readonly byWarehouse: readonly {
    readonly warehouse: { readonly id: string; readonly name: string };
    readonly qty: number;
  }[];
}

export interface BalanceQuery {
  readonly itemId?: string;
  readonly warehouseId?: string;
  readonly q?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface StockDetailQuery {
  /** 搜物品编码、名称、条码。 */
  readonly q?: string;
  /** 类目 id；只回该类目的物品。 */
  readonly categoryId?: string;
  /** 只回在该仓有库存或占用的物品。 */
  readonly warehouseId?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface TransactionQuery {
  readonly itemId?: string;
  readonly warehouseId?: string;
  /** 带时区的 ISO 时间串，按过账时刻过滤，含端点。 */
  readonly from?: string;
  readonly to?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

const searchOf = (query: object): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  return search.toString();
};

/** R-020 的现存量、流水与库存明细三个只读端点。 */
export class StockClient {
  constructor(private readonly api: ApiClient) {}

  balances(query: BalanceQuery = {}): Promise<EntityPage<Balance>> {
    return this.api.request<EntityPage<Balance>>({
      path: `stock/balances?${searchOf(query)}`,
    });
  }

  transactions(query: TransactionQuery = {}): Promise<EntityPage<Transaction>> {
    return this.api.request<EntityPage<Transaction>>({
      path: `stock/transactions?${searchOf(query)}`,
    });
  }

  detail(query: StockDetailQuery = {}): Promise<EntityPage<StockDetailRow>> {
    return this.api.request<EntityPage<StockDetailRow>>({
      path: `stock/detail?${searchOf(query)}`,
    });
  }
}
