import type { ApiClient } from '@nocobase/app-client';

import type { EntityPage } from '#components/erp/list-state';

import { INTERNAL_PRODUCTION_ENDPOINT } from './page-id.js';

export type InternalOrderStatus = 'draft' | 'issued' | 'completed';

/** 服务端 internalView / lineView 的形状；人员只有标识与姓名。 */
export interface InternalOrderRow {
  readonly id: string;
  readonly docNo: string;
  readonly demandDate: string | null;
  readonly productionDepartmentId: string;
  readonly productionUser: { readonly userId: string; readonly name: string };
  readonly salesOrderId: string | null;
  readonly status: InternalOrderStatus;
  readonly remark: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface InternalOrderLine {
  readonly id: string;
  readonly orderId: string;
  readonly section: 'product' | 'material';
  readonly itemId: string;
  readonly bomId: string | null;
  readonly plannedQty: number;
  readonly note: string | null;
}

export interface InternalOrderDetail extends InternalOrderRow {
  readonly lines: readonly InternalOrderLine[];
}

export interface InternalOrderQuery {
  readonly status?: string;
  readonly demandDateFrom?: string;
  readonly demandDateTo?: string;
  readonly page: number;
  readonly pageSize: number;
}

/** R-155 S5：建单/改单的明细行与请求体（服务端 InternalLineBody / CreateInternalBody）。 */
export interface InternalOrderLineInput {
  readonly section: 'product' | 'material';
  readonly itemId: string;
  readonly bomId?: string | null;
  readonly plannedQty: number;
  readonly note?: string | null;
}

export interface CreateInternalOrderInput {
  readonly demandDate?: string | null;
  readonly productionDepartmentId: string;
  readonly productionUserId: string;
  readonly salesOrderId?: string | null;
  readonly remark?: string;
  readonly lines: readonly InternalOrderLineInput[];
}

export type UpdateInternalOrderInput = Partial<CreateInternalOrderInput>;

export interface IssueOperationInput {
  readonly operationId: string;
  readonly planQty: number;
}

/** 按成品映射的条目：流程与工序一起生效，字段含义与顶层同口径。 */
export interface IssueItemRouteInput {
  readonly processRouteId?: string | null;
  readonly operations?: readonly IssueOperationInput[];
}

/** R-155 S2/S5：下达请求体；空 body 仍合法，routesByItemId 按成品行的 itemId 查表。 */
export interface IssueInternalOrderInput {
  readonly processRouteId?: string | null;
  readonly operations?: readonly IssueOperationInput[];
  readonly routesByItemId?: Readonly<Record<string, IssueItemRouteInput>>;
}

/** 其下工单只画路由需要的窄列；完整工单在工单页看。 */
export interface ChildWorkOrder {
  readonly id: string;
  readonly docNo: string;
  readonly product: { readonly code: string; readonly name: string };
  readonly planQty: number;
  readonly goodQty: number;
  readonly badQty: number;
  readonly status: string;
}

function searchOf(query: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  return search.toString();
}

/** RS-MFG-015：内部生产单列表、详情、下达、完成，以及其下工单的窄读。 */
export class InternalProductionClient {
  constructor(private readonly api: ApiClient) {}

  list(query: InternalOrderQuery): Promise<EntityPage<InternalOrderRow>> {
    return this.api.request<EntityPage<InternalOrderRow>>({
      path: `${INTERNAL_PRODUCTION_ENDPOINT}?${searchOf(query)}`,
    });
  }

  detail(id: string): Promise<InternalOrderDetail> {
    return this.api.request<InternalOrderDetail>({
      path: `${INTERNAL_PRODUCTION_ENDPOINT}/${encodeURIComponent(id)}`,
    });
  }

  create(body: CreateInternalOrderInput): Promise<InternalOrderRow> {
    return this.api.request<InternalOrderRow>({
      path: INTERNAL_PRODUCTION_ENDPOINT,
      method: 'POST',
      json: body as unknown as Record<string, unknown>,
    });
  }

  update(id: string, body: UpdateInternalOrderInput): Promise<InternalOrderRow> {
    return this.api.request<InternalOrderRow>({
      path: `${INTERNAL_PRODUCTION_ENDPOINT}/${encodeURIComponent(id)}`,
      method: 'PATCH',
      json: body as unknown as Record<string, unknown>,
    });
  }

  issue(
    id: string,
    body?: IssueInternalOrderInput,
  ): Promise<{ readonly workOrderIds: readonly string[] }> {
    return this.api.request<{ readonly workOrderIds: readonly string[] }>({
      path: `${INTERNAL_PRODUCTION_ENDPOINT}/${encodeURIComponent(id)}/issue`,
      method: 'POST',
      ...(body === undefined ? {} : { json: body as unknown as Record<string, unknown> }),
    });
  }

  complete(id: string): Promise<InternalOrderRow> {
    return this.api.request<InternalOrderRow>({
      path: `${INTERNAL_PRODUCTION_ENDPOINT}/${encodeURIComponent(id)}/complete`,
      method: 'POST',
    });
  }

  workOrders(internalProductionOrderId: string): Promise<EntityPage<ChildWorkOrder>> {
    return this.api.request<EntityPage<ChildWorkOrder>>({
      path: `work-orders?${searchOf({ internalProductionOrderId, page: 1, pageSize: 100 })}`,
    });
  }
}
