import type { ApiClient } from '@nocobase/app-client';

import type { EntityPage } from '#components/erp/list-state';

import { WORK_REPORT_ENDPOINTS } from './page-id.js';

/** 服务端 `view()` 的形状：良品率是 0–1 的比例，不落库。 */
export interface WorkReportRow {
  readonly id: string;
  readonly docNo: string;
  readonly workOrderId: string;
  readonly workOrderOperationId: string;
  readonly shiftId: string;
  readonly employee: { readonly userId: string; readonly name: string };
  /** 复刻补齐 第 6 条：工作中心 / 设备 / 质检状态。 */
  readonly workCenter?: { readonly id: string; readonly code: string | null; readonly name: string | null } | null;
  readonly equipment?: string | null;
  /** RS-MFG-013：报工备注。 */
  readonly note?: string | null;
  readonly inspectionStatus?: 'notInspected' | 'inspected' | null;
  readonly goodQty: number;
  readonly badQty: number;
  readonly goodRate: number;
  readonly defectItemId: string | null;
  readonly simultaneousComplete: boolean;
  readonly status: 'draft' | 'posted';
  readonly reportedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** 详情回包的窄摘要；列表端点没有这几个键，故为可选。 */
  readonly workOrder?: { readonly id: string; readonly docNo: string } | null;
  readonly operation?: {
    readonly id: string;
    readonly stepNo: number;
    readonly name: string;
  } | null;
  readonly shift?: { readonly id: string; readonly title: string } | null;
  readonly defectItems?: readonly {
    readonly defectItem: {
      readonly id: string;
      readonly code: string;
      readonly name: string;
    };
  }[];
}

/** 工单列表只取 status=online：服务端的 `assertReportable` 只放行在线工单。 */
export interface WorkOrderRow {
  readonly id: string;
  readonly docNo: string;
  readonly product?: {
    readonly code?: string;
    readonly name?: string;
  } | null;
  readonly planQty: number;
  readonly status: string;
}

export interface WorkOrderOperationRow {
  readonly id: string;
  readonly operationId: string;
  readonly operation: {
    readonly code?: string;
    readonly name?: string;
  } | null;
  readonly stepNo: number;
  readonly planQty: number;
  readonly goodQty: number;
  readonly badQty: number;
  readonly status: string;
}

export interface WorkOrderDetail extends WorkOrderRow {
  readonly operations: readonly WorkOrderOperationRow[];
}

export interface ShiftRow {
  readonly id: string;
  readonly title: string;
  readonly active: boolean;
}

export interface DefectRow {
  readonly id: string;
  readonly code?: string;
  readonly name: string;
  readonly active: boolean;
}

/** 员工只回标识与姓名；列表端点本身不带邮箱。 */
export interface EmployeeOption {
  readonly userId: string;
  readonly name: string | null;
}

/** 与服务端 `CreateWorkReportBody` 一致：数量是 number，不是字符串。 */
export interface WorkReportBody {
  readonly workOrderOperationId: string;
  readonly shiftId: string;
  readonly employeeUserId: string;
  readonly goodQty: number;
  readonly badQty: number;
  readonly defectItemId: string | null;
  readonly simultaneousComplete: boolean;
  readonly workCenterId?: string | null;
  readonly equipment?: string | null;
  readonly note?: string | null;
  readonly status: 'draft' | 'posted';
  /** R-092：扫（或手输）码定位工单时带上；没有 lookup 动作的前端不带这个键。 */
  readonly productUnitCode?: string;
}

/** 与服务端 `UpdateWorkReportBody` 一致：没有工单工序与 status。 */
export interface WorkReportPatch {
  readonly shiftId: string;
  readonly employeeUserId: string;
  readonly goodQty: number;
  readonly badQty: number;
  readonly defectItemId: string | null;
  readonly simultaneousComplete: boolean;
  readonly equipment: string | null;
  readonly note: string | null;
}

export interface ReportQuery {
  readonly workOrderId?: string;
  readonly shiftId?: string;
  readonly employeeUserId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

function queryOf(values: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  return search.toString();
}

/** 员工列表端点回的是 `{ data, meta }`，与其余业务端点的 `{ items, total }` 不同。 */
interface EmployeePage {
  readonly data: readonly EmployeeOption[];
  readonly meta: { readonly total: number };
}

/** R-023 W3-4 的报工页只走这些端点；缺字段或缺端点记在交付里，不在前端造数据。 */
export class WorkReportsClient {
  constructor(private readonly api: ApiClient) {}

  list(query: ReportQuery): Promise<EntityPage<WorkReportRow>> {
    return this.api.request<EntityPage<WorkReportRow>>({
      path: `${WORK_REPORT_ENDPOINTS.list}?${queryOf({ ...query })}`,
    });
  }

  detail(id: string): Promise<WorkReportRow> {
    return this.api.request<WorkReportRow>({
      path: `${WORK_REPORT_ENDPOINTS.list}/${encodeURIComponent(id)}`,
    });
  }

  create(body: WorkReportBody): Promise<WorkReportRow> {
    return this.api.request<WorkReportRow>({
      path: WORK_REPORT_ENDPOINTS.list,
      method: 'POST',
      json: body,
    });
  }

  update(id: string, patch: WorkReportPatch): Promise<WorkReportRow> {
    return this.api.request<WorkReportRow>({
      path: `${WORK_REPORT_ENDPOINTS.list}/${encodeURIComponent(id)}`,
      method: 'PATCH',
      json: patch,
    });
  }

  post(id: string): Promise<WorkReportRow> {
    return this.api.request<WorkReportRow>({
      path: `${WORK_REPORT_ENDPOINTS.list}/${encodeURIComponent(id)}/post`,
      method: 'POST',
    });
  }

  reportableWorkOrders(): Promise<EntityPage<WorkOrderRow>> {
    return this.api.request<EntityPage<WorkOrderRow>>({
      path: `${WORK_REPORT_ENDPOINTS.workOrders}?${queryOf({ status: 'online', pageSize: 100 })}`,
    });
  }

  workOrder(id: string): Promise<WorkOrderDetail> {
    return this.api.request<WorkOrderDetail>({
      path: `${WORK_REPORT_ENDPOINTS.workOrders}/${encodeURIComponent(id)}`,
    });
  }

  shifts(): Promise<EntityPage<ShiftRow>> {
    return this.api.request<EntityPage<ShiftRow>>({
      path: `${WORK_REPORT_ENDPOINTS.shifts}?${queryOf({ pageSize: 100 })}`,
    });
  }

  defectItems(): Promise<EntityPage<DefectRow>> {
    return this.api.request<EntityPage<DefectRow>>({
      path: `${WORK_REPORT_ENDPOINTS.defectItems}?${queryOf({ active: 'active', pageSize: 100 })}`,
    });
  }

  employees(): Promise<EmployeePage> {
    return this.api.request<EmployeePage>({
      path: `${WORK_REPORT_ENDPOINTS.employees}?${queryOf({ pageSize: 100 })}`,
    });
  }
}
