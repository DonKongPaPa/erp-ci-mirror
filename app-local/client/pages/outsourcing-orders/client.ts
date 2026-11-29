import type { ApiClient } from '@nocobase/app-client';

import type { EntityPage } from '#components/erp/list-state';

/**
 * R-094 整单委外端点的客户端。形状照 `server/routes/outsourcing-schemas.ts` 与
 * `server/providers/outsourcing.ts`：端点直接回对象或一页，没有 `{ data }` 外层；
 * 列表不回两区明细，`processingFee` 键只在持 feeView 的详情里出现。
 */
export type OutsourceStatus = 'draft' | 'issued' | 'completed' | 'void';

export interface OutsourceItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly itemType: string;
  readonly unitCode: string;
}
export interface OutsourceRef {
  readonly id: string;
  readonly name: string;
}
export interface OutsourcePartner extends OutsourceRef {
  readonly code: string;
}
export interface OutsourceLine {
  readonly id: string;
  readonly orderId: string;
  readonly itemId: string;
  readonly batchNo: string;
  readonly productionDate: string | null;
  readonly expiryDate: string | null;
  readonly qty: number;
  readonly note: string | null;
  readonly item: OutsourceItem;
}
export interface OutsourcingOrder {
  readonly id: string;
  readonly docNo: string;
  readonly recordDate: string;
  readonly sourceWarehouseId: string;
  readonly targetWarehouseId: string;
  readonly partnerId: string;
  readonly status: OutsourceStatus;
  readonly remark: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly partner: OutsourcePartner;
  readonly sourceWarehouse: OutsourceRef;
  readonly targetWarehouse: OutsourceRef;
  readonly productLines: readonly OutsourceLine[];
  readonly materialLines: readonly OutsourceLine[];
  readonly processingFee?: number | null;
}
/** 列表行没有两区明细，也没有加工费。 */
export type OutsourcingSummary = Omit<
  OutsourcingOrder,
  'productLines' | 'materialLines'
>;

export interface OutsourcingListQuery {
  readonly status?: OutsourceStatus;
  readonly partnerId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly page: number;
  readonly pageSize: number;
}
export interface OutsourceLineInput {
  readonly itemId: string;
  readonly batchNo?: string;
  readonly productionDate?: string | null;
  readonly expiryDate?: string | null;
  readonly qty: number;
  readonly note?: string | null;
}
export interface CreateOutsourceInput {
  readonly recordDate: string;
  readonly sourceWarehouseId: string;
  readonly targetWarehouseId: string;
  readonly partnerId: string;
  readonly processingFee?: number | null;
  readonly remark?: string;
  readonly productLines: readonly OutsourceLineInput[];
  readonly materialLines: readonly OutsourceLineInput[];
}
export interface UpdateOutsourceInput {
  readonly recordDate?: string;
  readonly sourceWarehouseId?: string;
  readonly targetWarehouseId?: string;
  readonly partnerId?: string;
  readonly processingFee?: number | null;
  readonly remark?: string;
  readonly productLines?: readonly OutsourceLineInput[];
  readonly materialLines?: readonly OutsourceLineInput[];
}
export interface CompleteResult {
  readonly receiptDocId: string;
}
/** 库存单据列表行里页面只要这几列（列表端点本来就不带明细）。 */
export interface GeneratedDoc {
  readonly id: string;
  readonly docNo: string;
  readonly docType: 'in' | 'out';
  readonly reason: string;
  readonly sourceType: string | null;
  readonly sourceId: string | null;
}

function searchOf(query: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  return search.toString();
}

export class OutsourcingClient {
  constructor(private readonly api: ApiClient) {}

  list(query: OutsourcingListQuery): Promise<EntityPage<OutsourcingSummary>> {
    return this.api.request<EntityPage<OutsourcingSummary>>({
      path: `outsourcing-orders?${searchOf(query)}`,
    });
  }

  detail(id: string): Promise<OutsourcingOrder> {
    return this.api.request<OutsourcingOrder>({
      path: `outsourcing-orders/${encodeURIComponent(id)}`,
    });
  }

  create(input: CreateOutsourceInput): Promise<OutsourcingOrder> {
    return this.api.request<OutsourcingOrder>({
      path: 'outsourcing-orders',
      method: 'POST',
      json: input,
    });
  }

  update(id: string, input: UpdateOutsourceInput): Promise<OutsourcingOrder> {
    return this.api.request<OutsourcingOrder>({
      path: `outsourcing-orders/${encodeURIComponent(id)}`,
      method: 'PATCH',
      json: input,
    });
  }

  complete(id: string): Promise<CompleteResult> {
    return this.api.request<CompleteResult>({
      path: `outsourcing-orders/${encodeURIComponent(id)}/complete`,
      method: 'POST',
    });
  }

  void(id: string, reason: string): Promise<OutsourcingOrder> {
    return this.api.request<OutsourcingOrder>({
      path: `outsourcing-orders/${encodeURIComponent(id)}/void`,
      method: 'POST',
      json: { reason },
    });
  }

  /** 服务端没有按委外单反查库存单的端点，用既有列表端点取回来源是本单的单据。 */
  generatedDocs(partnerId: string, docType: 'in' | 'out'): Promise<EntityPage<GeneratedDoc>> {
    const query = searchOf({ reason: docType === 'out' ? 'other_out' : 'other_in', partnerId, pageSize: 100 });
    return this.api.request<EntityPage<GeneratedDoc>>({
      path: `stock-docs?${query}`,
    });
  }
}
