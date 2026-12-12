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

  issue(id: string): Promise<{ readonly workOrderIds: readonly string[] }> {
    return this.api.request<{ readonly workOrderIds: readonly string[] }>({
      path: `${INTERNAL_PRODUCTION_ENDPOINT}/${encodeURIComponent(id)}/issue`,
      method: 'POST',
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
