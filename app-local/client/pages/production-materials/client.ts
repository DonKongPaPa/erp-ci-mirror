import type { ApiClient } from '@nocobase/app-client';

import type { EntityPage } from '#components/erp/list-state';

import { ISSUEABLE_WORK_ORDER_STATUSES } from './page-id.js';

/** 与服务端 production-material-schemas.ts / production-materials.ts 的响应逐键对应。 */
export type DocStatus = 'draft' | 'posted' | 'void';

export interface ItemSummary {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unitCode: string;
}
export interface Ref {
  readonly id: string;
  readonly name: string;
}
export interface IssueLine {
  readonly id: string;
  readonly issueId: string;
  readonly itemId: string;
  readonly item: ItemSummary;
  readonly plannedQty: number;
  readonly qty: number;
  readonly bomNodeId: string | null;
  readonly warehouseId: string | null;
  readonly batchNo: string | null;
  readonly overIssued: boolean;
  readonly note: string | null;
}
export interface IssueDoc {
  readonly id: string;
  readonly docNo: string;
  readonly workOrderId: string;
  readonly issueDate: string;
  readonly warehouseId: string;
  readonly status: DocStatus;
  readonly remark: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lines: readonly IssueLine[];
}
export interface ReturnLine {
  readonly id: string;
  readonly returnId: string;
  readonly issueLineId: string;
  readonly itemId: string;
  readonly item: ItemSummary;
  readonly qty: number;
  readonly note: string | null;
}
export interface ReturnDoc {
  readonly id: string;
  readonly docNo: string;
  readonly workOrderId: string;
  readonly returnDate: string;
  readonly warehouseId: string;
  readonly status: DocStatus;
  readonly remark: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lines: readonly ReturnLine[];
}

export interface WorkOrderOption {
  readonly id: string;
  readonly docNo: string;
  readonly productId: string;
  readonly product: Ref | null;
  readonly status: string;
  readonly planQty: number;
  readonly demandDate: string | null;
  readonly lockedBom: { readonly bomId: string; readonly effectiveFrom: string } | null;
}
export interface ExplodeTotal {
  readonly itemId: string;
  readonly code: string;
  readonly name: string;
  readonly unitCode: string;
  readonly qty: number;
  readonly bomNodeId?: string;
}
export interface ExplodeResult {
  readonly totals: readonly ExplodeTotal[];
  readonly nodes: readonly { readonly nodeId: string; readonly itemId: string }[];
}

export interface WarehouseOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status: string;
}
export interface ItemOption extends ItemSummary {
  readonly status: string;
}

export interface DocListQuery {
  readonly status?: string;
  readonly workOrderId?: string;
  readonly q?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface CreateIssueBody {
  readonly workOrderId: string;
  readonly issueDate?: string;
  readonly warehouseId: string;
  readonly remark?: string;
  readonly lines: readonly {
    readonly itemId: string;
    readonly qty: number;
    readonly plannedQty?: number;
    readonly bomNodeId?: string;
    readonly warehouseId?: string;
    readonly batchNo?: string;
    readonly note?: string;
  }[];
}
export interface CreateReturnBody {
  readonly workOrderId: string;
  readonly returnDate?: string;
  readonly warehouseId: string;
  readonly remark?: string;
  readonly lines: readonly {
    readonly issueLineId: string;
    readonly qty: number;
    readonly itemId?: string;
    readonly note?: string;
  }[];
}

function searchOf(query: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  return search.toString();
}

/** 端点直接回对象或一页，没有 `{ data }` 外层（与既有库存页一致）。 */
export class ProductionMaterialsClient {
  constructor(private readonly api: ApiClient) {}

  listIssues(query: DocListQuery = {}): Promise<EntityPage<IssueDoc>> {
    return this.api.request<EntityPage<IssueDoc>>({
      path: `production-issues?${searchOf(query)}`,
    });
  }

  detailIssue(id: string): Promise<IssueDoc> {
    return this.api.request<IssueDoc>({ path: `production-issues/${encodeURIComponent(id)}` });
  }

  listReturns(query: DocListQuery = {}): Promise<EntityPage<ReturnDoc>> {
    return this.api.request<EntityPage<ReturnDoc>>({
      path: `material-returns?${searchOf(query)}`,
    });
  }

  detailReturn(id: string): Promise<ReturnDoc> {
    return this.api.request<ReturnDoc>({ path: `material-returns/${encodeURIComponent(id)}` });
  }

  createIssue(body: CreateIssueBody): Promise<IssueDoc> {
    return this.api.request<IssueDoc>({ path: 'production-issues', method: 'POST', json: body });
  }

  createReturn(body: CreateReturnBody): Promise<ReturnDoc> {
    return this.api.request<ReturnDoc>({ path: 'material-returns', method: 'POST', json: body });
  }

  voidIssue(id: string, reason: string): Promise<IssueDoc> {
    return this.api.request<IssueDoc>({
      path: `production-issues/${encodeURIComponent(id)}/void`,
      method: 'POST',
      json: { reason },
    });
  }

  /** R-155 S3：过账由仓管做（POST /production-issues/:id/post，库存不足回 422）。 */
  postIssue(id: string): Promise<IssueDoc> {
    return this.api.request<IssueDoc>({
      path: `production-issues/${encodeURIComponent(id)}/post`,
      method: 'POST',
    });
  }

  voidReturn(id: string, reason: string): Promise<ReturnDoc> {
    return this.api.request<ReturnDoc>({
      path: `material-returns/${encodeURIComponent(id)}/void`,
      method: 'POST',
      json: { reason },
    });
  }

  /** 只列可领料的工单：服务端按 status 过滤，页面不自行猜工单状态。 */
  async issueableWorkOrders(): Promise<readonly WorkOrderOption[]> {
    const pages = await Promise.all(
      ISSUEABLE_WORK_ORDER_STATUSES.map((status) =>
        this.api.request<EntityPage<WorkOrderOption>>({
          path: `work-orders?${searchOf({ status, page: 1, pageSize: 100 })}`,
        }),
      ),
    );
    return pages.flatMap((result) => result.items);
  }

  workOrder(id: string): Promise<WorkOrderOption> {
    return this.api.request<WorkOrderOption>({ path: `work-orders/${encodeURIComponent(id)}` });
  }

  /** 计划消耗量由工单锁定的 BOM 展开带出；没有 boms.explode 的会话不调用。 */
  explode(productId: string, asOf: string): Promise<ExplodeResult> {
    return this.api.request<ExplodeResult>({
      path: `boms/explode?${searchOf({ productId, asOf, levels: '1' })}`,
    });
  }

  /**
   * 累计已领：端点没有直接给这个数，按服务端 issuedBefore 的口径从同工单领料单明细汇总。
   * 只取第一页（100 张），超出部分在交付里记为缺口。
   */
  async issuedByWorkOrder(workOrderId: string): Promise<ReadonlyMap<string, number>> {
    const result = await this.listIssues({ workOrderId, pageSize: 100 });
    const issued = new Map<string, number>();
    for (const doc of result.items) {
      if (doc.status === 'void') continue;
      for (const line of doc.lines ?? []) {
        issued.set(line.itemId, (issued.get(line.itemId) ?? 0) + line.qty);
      }
    }
    return issued;
  }

  /** 一行已退数量：同样按服务端的未作废口径汇总。 */
  async returnedByWorkOrder(workOrderId: string): Promise<ReadonlyMap<string, number>> {
    const result = await this.listReturns({ workOrderId, pageSize: 100 });
    const returned = new Map<string, number>();
    for (const doc of result.items) {
      if (doc.status === 'void') continue;
      for (const line of doc.lines ?? []) {
        returned.set(line.issueLineId, (returned.get(line.issueLineId) ?? 0) + line.qty);
      }
    }
    return returned;
  }
}
