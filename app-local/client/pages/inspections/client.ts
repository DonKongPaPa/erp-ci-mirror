import type { ApiClient } from '@nocobase/app-client';

import type { EntityPage } from '#components/erp/list-state';

/**
 * R-070 检验单端点的客户端。端点直接回对象或一页，没有 `{ data }` 外层。
 * 四个算列（不合格、可入库、退货）由服务端算，请求体只送原始输入；
 * 人员只回标识与姓名，供应商与采购单都只是摘要，物料摘要不回单价。
 */

export type InspectionStatus =
  | 'pending' | 'passed' | 'partial' | 'failed' | 'void';
export type InspectionTypeCode = 'full' | 'sampling' | 'exempt';
/** R-070 一张表承接三场景；R-117 再扩 OQC 与自由质检，判定仍只有两种。 */
export type InspectionScene = 'iqc' | 'ipqc' | 'fqc' | 'oqc' | 'free';
export type InspectionVerdict = 'pass' | 'fail';
/** 上游摘要只回单号与状态，不含金额、工价与经办人联系方式。 */
export interface SourceRef {
  readonly id: string;
  readonly docNo: string;
  readonly status: string;
}
/** 详情追加的 IPQC 工序摘要：序号与名称。 */
export interface WorkOrderOperationSummary {
  readonly id: string;
  readonly stepNo: number;
  readonly name: string;
}
/** 详情追加的 FQC 引用清单：只要单号与状态。 */
export interface ReferencedStockDoc {
  readonly stockDocId: string;
  readonly docNo: string;
  readonly status: string;
}

export interface ItemSummary {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unitCode: string;
}
export interface PersonSummary { readonly userId: string; readonly name: string; }
export interface SupplierSummary {
  readonly id: string; readonly code: string; readonly name: string;
}
export interface OrderSummary {
  readonly id: string; readonly orderNo: string; readonly orderDate: string;
}
export interface InspectionFile {
  readonly id: string; readonly name: string; readonly contentType: string;
  readonly size: number;
}

export interface InspectionLine {
  readonly id: string;
  readonly itemId: string;
  readonly item: ItemSummary;
  readonly purchaseQty: number;
  readonly inspectionTypeCode: InspectionTypeCode;
  readonly receivedQty: number;
  readonly inspectionQty: number;
  readonly qualifiedQty: number;
  readonly unqualifiedQty: number;
  readonly releasableQty: number;
  readonly returnQty: number;
  readonly samplingQty: number;
  readonly samplingQualifiedQty: number;
  readonly lossQty: number;
  readonly retainedQty: number;
  readonly note: string | null;
  /** IPQC 挂到工单工序；FQC 挂到完工入库明细行；IQC 两者都为空。 */
  readonly workOrderOperationId: string | null;
  readonly sourceLineId: string | null;
}

export interface InspectionOrder {
  readonly id: string;
  readonly docNo: string;
  readonly inspectionDate: string;
  readonly scene: InspectionScene;
  /** IPQC / FQC = 工单 id（FQC 历史兼容完工入库单 id）；IQC 为空。 */
  readonly sourceId: string | null;
  readonly verdict: InspectionVerdict | null;
  readonly workOrder: SourceRef | null;
  readonly stockDoc: SourceRef | null;
  readonly workOrderOperation: WorkOrderOperationSummary | null;
  readonly referencedBy: readonly ReferencedStockDoc[];
  readonly status: InspectionStatus;
  readonly purchaseOrder: OrderSummary | null;
  readonly supplier: SupplierSummary | null;
  readonly inspector: PersonSummary | null;
  readonly remark: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lines: readonly InspectionLine[];
  readonly files: readonly InspectionFile[];
}

/** 列表的物品概要：只回编码、名称、规格、单位，不带单价与供应商联系人。 */
export interface InspectionItemSummary {
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unitCode: string;
}

/** 列表行不带明细、附件与详情专属的两段摘要；物品概要与新建人只出现在列表。 */
export type InspectionSummary = Omit<
  InspectionOrder,
  'lines' | 'files' | 'workOrderOperation' | 'referencedBy'
> & {
  readonly itemSummary: readonly InspectionItemSummary[];
  readonly createdBy: PersonSummary | null;
};

export interface InspectionListQuery {
  readonly status?: InspectionStatus;
  readonly scene?: InspectionScene;
  readonly workOrderId?: string;
  readonly purchaseOrderId?: string;
  readonly supplierId?: string;
  readonly inspectorUserId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly q?: string;
  readonly page: number;
  readonly pageSize: number;
}

/** 新建选单数据源：只回可检订单与行，授权走 inspectionOrders.view。 */
export interface OrderOptionLine {
  readonly itemId: string;
  readonly item: ItemSummary;
  readonly purchaseQty: number;
  readonly receivedRemainQty: number;
}
export interface OrderOption {
  readonly id: string;
  readonly orderNo: string;
  readonly orderDate: string;
  readonly supplier: SupplierSummary | null;
  readonly lines: readonly OrderOptionLine[];
}
export interface OrderOptionsQuery {
  readonly q?: string;
  /** R-021 条目 11：详情页「检验」按钮按订单 id 取一张订单（预填新建表单）。 */
  readonly purchaseOrderId?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface InspectionLineInput {
  readonly itemId: string;
  readonly inspectionTypeCode: InspectionTypeCode;
  readonly receivedQty: number;
  readonly inspectionQty: number;
  readonly qualifiedQty: number;
  readonly samplingQty: number;
  readonly samplingQualifiedQty: number;
  readonly lossQty?: number;
  readonly retainedQty?: number;
  readonly note?: string;
  readonly workOrderOperationId?: string | null;
  readonly sourceLineId?: string | null;
}

export interface CreateInspectionInput {
  readonly inspectionDate?: string;
  readonly scene?: InspectionScene;
  readonly sourceId?: string | null;
  readonly verdict?: InspectionVerdict | null;
  /** IQC 专用；IPQC / FQC 场景整键不传，不是传空串。 */
  readonly purchaseOrderId?: string;
  readonly inspectorUserId?: string;
  readonly remark?: string;
  readonly fileIds?: readonly string[];
  readonly lines: readonly InspectionLineInput[];
}
export interface UpdateInspectionInput {
  readonly inspectionDate?: string;
  readonly inspectorUserId?: string;
  readonly remark?: string;
  readonly fileIds?: readonly string[];
  readonly lines?: readonly InspectionLineInput[];
}

/** 仓管建采购入库单时选检验单用的窄形状（receiveView）。 */
export interface ReceivableLine {
  readonly inspectionLineId: string;
  readonly itemId: string;
  readonly warehouseId: string;
  readonly batchNo: string;
  readonly releasableQty: number;
  readonly remainQty: number;
}
export interface ReceivableInspection {
  readonly id: string;
  readonly docNo: string;
  readonly inspectionDate: string;
  readonly status: 'passed' | 'partial';
  readonly purchaseOrderId: string;
  readonly lines: readonly ReceivableLine[];
}
export interface ReceivableQuery {
  readonly purchaseOrderId?: string;
  readonly q?: string;
  readonly page: number;
  readonly pageSize: number;
}

/**
 * R-070 加片二：FQC 可入库窄读。响应没有备注、检验人、单价与上游单号，
 * 仓管只需要「哪张 FQC 还能入多少」，不要绕路用整张检验单详情拼。
 */
export interface FqcReceivableLine {
  readonly inspectionLineId: string;
  readonly itemId: string;
  readonly warehouseId: string;
  readonly batchNo: string;
  readonly releasableQty: number;
  readonly remainQty: number;
}
export interface FqcReceivableInspection {
  readonly id: string;
  readonly docNo: string;
  readonly inspectionDate: string;
  readonly status: 'passed' | 'partial';
  readonly sourceId: string;
  readonly workOrderId: string | null;
  readonly lines: readonly FqcReceivableLine[];
}
export interface FqcReceivableQuery {
  readonly workOrderId?: string;
  readonly q?: string;
  readonly page: number;
  readonly pageSize: number;
}

/** 新建检验单选来源单据的窄回包：标识 + 单号 + 认单用的最小摘要。 */
export interface SourceOptionsQuery {
  readonly q?: string;
  readonly page: number;
  readonly pageSize: number;
}
export interface WorkOrderSourceOption {
  readonly id: string;
  readonly docNo: string;
  readonly product: { readonly code: string; readonly name: string };
  readonly status: string;
}
export interface ProductionReceiptSourceOption {
  readonly id: string;
  readonly docNo: string;
  readonly docDate: string;
  readonly warehouseName: string;
}
export interface SalesIssueSourceOption {
  readonly id: string;
  readonly docNo: string;
  readonly docDate: string;
  readonly customerName: string | null;
}

function searchOf(query: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  return search.toString();
}

export class InspectionsClient {
  constructor(private readonly api: ApiClient) {}

  list(query: InspectionListQuery): Promise<EntityPage<InspectionSummary>> {
    return this.api.request<EntityPage<InspectionSummary>>({
      path: `inspections?${searchOf(query)}`,
    });
  }

  detail(id: string): Promise<InspectionOrder> {
    return this.api.request<InspectionOrder>({
      path: `inspections/${encodeURIComponent(id)}`,
    });
  }

  create(input: CreateInspectionInput): Promise<InspectionOrder> {
    return this.api.request<InspectionOrder>({
      path: 'inspections',
      method: 'POST',
      json: input,
    });
  }

  update(id: string, input: UpdateInspectionInput): Promise<InspectionOrder> {
    return this.api.request<InspectionOrder>({
      path: `inspections/${encodeURIComponent(id)}`,
      method: 'PATCH',
      json: input,
    });
  }

  complete(id: string): Promise<InspectionOrder> {
    return this.api.request<InspectionOrder>({
      path: `inspections/${encodeURIComponent(id)}/complete`,
      method: 'POST',
    });
  }

  revokeComplete(id: string, reason: string): Promise<InspectionOrder> {
    return this.api.request<InspectionOrder>({
      path: `inspections/${encodeURIComponent(id)}/revoke-complete`,
      method: 'POST',
      json: { reason },
    });
  }

  void(id: string, reason: string): Promise<InspectionOrder> {
    return this.api.request<InspectionOrder>({
      path: `inspections/${encodeURIComponent(id)}/void`,
      method: 'POST',
      json: { reason },
    });
  }

  orderOptions(query: OrderOptionsQuery): Promise<EntityPage<OrderOption>> {
    return this.api.request<EntityPage<OrderOption>>({
      path: `inspections/order-options?${searchOf(query)}`,
    });
  }

  /** 仓管从检验单选可入库行，窄读；响应里没有备注、检验人、单价。 */
  receivable(query: ReceivableQuery): Promise<EntityPage<ReceivableInspection>> {
    return this.api.request<EntityPage<ReceivableInspection>>({
      path: `inspections/receivable-options?${searchOf(query)}`,
    });
  }

  /** 仓管建完工入库单时按工单取 FQC 可入库数量，窄读动作 fqcReceiveView。 */
  fqcReceivable(query: FqcReceivableQuery): Promise<EntityPage<FqcReceivableInspection>> {
    return this.api.request<EntityPage<FqcReceivableInspection>>({
      path: `inspections/receivable-for-production?${searchOf(query)}`,
    });
  }

  /** 三个来源窄读：能建检验单就能选来源，只看得见认单需要的字段。 */
  sourceWorkOrders(query: SourceOptionsQuery): Promise<EntityPage<WorkOrderSourceOption>> {
    return this.api.request<EntityPage<WorkOrderSourceOption>>({
      path: `inspections/source-work-orders?${searchOf(query)}`,
    });
  }

  /** R-099：FQC 来源选工单——只列末道工序已有过账报工的工单。 */
  sourceFqcWorkOrders(query: SourceOptionsQuery): Promise<EntityPage<WorkOrderSourceOption>> {
    return this.api.request<EntityPage<WorkOrderSourceOption>>({
      path: `inspections/source-fqc-work-orders?${searchOf(query)}`,
    });
  }

  sourceProductionReceipts(query: SourceOptionsQuery): Promise<EntityPage<ProductionReceiptSourceOption>> {
    return this.api.request<EntityPage<ProductionReceiptSourceOption>>({
      path: `inspections/source-production-receipts?${searchOf(query)}`,
    });
  }

  sourceSalesIssues(query: SourceOptionsQuery): Promise<EntityPage<SalesIssueSourceOption>> {
    return this.api.request<EntityPage<SalesIssueSourceOption>>({
      path: `inspections/source-sales-issues?${searchOf(query)}`,
    });
  }
}
