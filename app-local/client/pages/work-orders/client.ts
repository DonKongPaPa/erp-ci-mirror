import type { ApiClient } from '@nocobase/app-client';

import type { EntityPage } from '#components/erp/list-state';

import type {
  CreateWorkOrderInput,
  WorkOrder,
  WorkOrderListQuery,
} from './model.js';
import { WORK_ORDERS_ENDPOINT } from './page-id.js';

function searchOf(query: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '' && value !== null)
      search.set(key, String(value));
  }
  return search.toString();
}

/** R-023 W3-3 工单的六个读写入口：没有删除，也没有改锁版快照的入口。 */
export class WorkOrdersClient {
  constructor(private readonly api: ApiClient) {}

  list(query: WorkOrderListQuery): Promise<EntityPage<WorkOrder>> {
    return this.api.request<EntityPage<WorkOrder>>({
      path: `${WORK_ORDERS_ENDPOINT}?${searchOf(query)}`,
    });
  }

  detail(id: string): Promise<WorkOrder> {
    return this.api.request<WorkOrder>({
      path: `${WORK_ORDERS_ENDPOINT}/${encodeURIComponent(id)}`,
    });
  }

  create(body: CreateWorkOrderInput): Promise<WorkOrder> {
    return this.api.request<WorkOrder>({
      path: WORK_ORDERS_ENDPOINT,
      method: 'POST',
      json: body as unknown as Record<string, unknown>,
    });
  }

  operate(id: string, action: 'online' | 'complete' | 'close'): Promise<WorkOrder> {
    return this.api.request<WorkOrder>({
      path: `${WORK_ORDERS_ENDPOINT}/${encodeURIComponent(id)}/${action}`,
      method: 'POST',
    });
  }

  reopen(id: string, operationId: string): Promise<WorkOrder> {
    return this.api.request<WorkOrder>({
      path: `${WORK_ORDERS_ENDPOINT}/${encodeURIComponent(id)}/operations/${encodeURIComponent(operationId)}/reopen`,
      method: 'POST',
    });
  }

  /**
   * RS-MFG-012：复制成一张新工单。无 body 或只带 demandDate；服务端对空 body 也回 201，
   * 已关闭的源回 422 WORK_ORDER_NOT_COPYABLE。
   */
  copy(id: string, body?: { readonly demandDate?: string }): Promise<WorkOrder> {
    return this.api.request<WorkOrder>({
      path: `${WORK_ORDERS_ENDPOINT}/${encodeURIComponent(id)}/copy`,
      method: 'POST',
      json: body ?? {},
    });
  }

  /** R-099：一个事务里建合格 FQC、建生产入库单并过账。 */
  fqcAndReceive(
    id: string,
    body: { readonly warehouseId: string; readonly batchNo?: string },
  ): Promise<{
    readonly inspectionId: string;
    readonly inspectionDocNo: string;
    readonly stockDocId: string;
    readonly stockDocNo: string;
  }> {
    return this.api.request({
      path: `${WORK_ORDERS_ENDPOINT}/${encodeURIComponent(id)}/fqc-and-receive`,
      method: 'POST',
      json: body as unknown as Record<string, unknown>,
    });
  }
}
