import type { ApiClient } from '@nocobase/app-client';

import type { EntityPage } from '#components/erp/list-state';

/** R-092：端点直接回对象或一页，没有 `{ data }` 外层。人员只回 `{ userId, name }`。 */
export type UnitStatus = 'generated' | 'reported' | 'received' | 'void';

export interface ProductUnitRow {
  readonly id: string;
  readonly unitCode: string;
  readonly itemId: string;
  readonly workOrderId: string;
  readonly status: UnitStatus;
  readonly reportedAt: string | null;
  readonly receivedAt: string | null;
  readonly createdAt: string;
  readonly employee?: { readonly userId: string; readonly name: string } | null;
}

export interface ProductUnitQuery {
  readonly workOrderId?: string;
  readonly status?: string;
  readonly q?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface LookupOperation {
  readonly workOrderOperationId: string;
  readonly stepNo: number;
  readonly operationName: string | null;
  readonly status: string;
}

export interface ProductUnitLookup {
  readonly unitCode: string;
  readonly workOrderId: string;
  readonly workOrderNo: string | null;
  readonly operations: readonly LookupOperation[];
  readonly status: UnitStatus;
}

export interface TraceReport {
  readonly id: string;
  readonly docNo: string;
  readonly reportedAt: string | null;
  readonly employee: { readonly userId: string; readonly name: string };
  readonly primary: boolean;
}

/** R-006 反查：只回这五个字段；领料按工单记，结果粒度到工单，不按单台记。 */
export interface TraceByBatchRow {
  readonly unitCode: string;
  readonly workOrderId: string;
  readonly workOrderNo: string | null;
  readonly status: UnitStatus;
  readonly batchNo: string | null;
}

export interface TraceByBatchQuery {
  readonly itemId: string;
  readonly batchNo: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface TraceResponse {
  readonly unitCode: string;
  readonly workOrder?: {
    readonly id: string;
    readonly docNo: string;
    readonly planQty: number;
    readonly status: string;
  } | null;
  readonly reports?: readonly TraceReport[];
  readonly batches?: readonly string[];
  readonly receipt?: {
    readonly id: string;
    readonly docNo: string | null;
    readonly batchNo: string | null;
    readonly receivedAt: string | null;
  } | null;
}

function searchOf(query: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  return search.toString();
}

export class ProductUnitsClient {
  constructor(private readonly api: ApiClient) {}

  list(query: ProductUnitQuery): Promise<EntityPage<ProductUnitRow>> {
    return this.api.request<EntityPage<ProductUnitRow>>({
      path: `product-units?${searchOf(query)}`,
    });
  }

  generate(workOrderId: string, qty: number): Promise<{ codes: string[] }> {
    return this.api.request<{ codes: string[] }>({
      path: `work-orders/${encodeURIComponent(workOrderId)}/product-units`,
      method: 'POST',
      json: { qty },
    });
  }

  voidUnit(id: string, reason: string): Promise<ProductUnitRow> {
    return this.api.request<ProductUnitRow>({
      path: `product-units/${encodeURIComponent(id)}/void`,
      method: 'POST',
      json: { reason },
    });
  }

  lookup(code: string): Promise<ProductUnitLookup> {
    return this.api.request<ProductUnitLookup>({
      path: `product-units/lookup?${searchOf({ code })}`,
    });
  }

  trace(code: string): Promise<TraceResponse> {
    return this.api.request<TraceResponse>({
      path: `product-units/${encodeURIComponent(code)}/trace`,
    });
  }

  traceByBatch(query: TraceByBatchQuery): Promise<EntityPage<TraceByBatchRow>> {
    return this.api.request<EntityPage<TraceByBatchRow>>({
      path: `product-units/trace-by-batch?${searchOf(query)}`,
    });
  }
}
