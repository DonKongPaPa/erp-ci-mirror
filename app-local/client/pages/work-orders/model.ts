import { ApiClientError } from '@nocobase/app-client';

import { errorText, type Translate } from '#components/erp/messages';

/** 服务端 workOrderView / operationViews 的形状；摘要里没有金额、没有人员联系方式。 */
export interface SummaryRef {
  readonly id: string;
  readonly code?: string;
  readonly name?: string;
  readonly orderNo?: string;
  readonly orderDate?: string | null;
  readonly spec?: string | null;
  readonly unitCode?: string;
  readonly docNo?: string;
  readonly version?: string;
  readonly effectiveFrom?: string | null;
  readonly effectiveTo?: string | null;
}

export interface WorkOrderOperation {
  readonly id: string;
  readonly workOrderId: string;
  readonly operationId: string;
  readonly operation: { readonly id: string; readonly code: string; readonly name: string } | null;
  readonly stepNo: number;
  readonly planQty: number;
  readonly goodQty: number;
  readonly badQty: number;
  readonly reopenCount: number;
  readonly status: string;
}

export interface WorkOrder {
  readonly id: string;
  readonly docNo: string;
  /** 复刻补齐 第 5 条：名称、计划起止、负责人、良品汇总与逐工序进度（读时算）。 */
  readonly name?: string | null;
  readonly plannedStartAt?: string | null;
  readonly plannedEndAt?: string | null;
  readonly owner?: { readonly userId: string; readonly name: string } | null;
  readonly sourceKey?: string | null;
  readonly goodQty?: number;
  readonly badQty?: number;
  readonly goodRate?: number;
  readonly goodProgress?: readonly {
    readonly operationId: string;
    readonly stepNo: number;
    readonly name: string | null;
    readonly goodQty: number;
    readonly planQty: number;
    readonly percent: number | null;
  }[];
  readonly salesOrderId: string | null;
  readonly salesOrder: SummaryRef | null;
  readonly internalProductionOrderId: string | null;
  readonly productId: string;
  readonly product: SummaryRef;
  readonly demandDate: string | null;
  readonly planQty: number;
  readonly lockedBom: SummaryRef;
  readonly lockedBomVersion: string | null;
  readonly priority: string | null;
  readonly status: string;
  readonly remark: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly operations?: readonly WorkOrderOperation[];
  /** R-099：详情回报的完工检验与入库摘要；列表不带。 */
  readonly fqcReceipt?: WorkOrderFqcReceipt;
}

export const FQC_RECEIPT_BLOCKERS = [
  'WO_NOT_ONLINE',
  'WO_NO_OPERATIONS',
  'WO_NO_GOOD_QTY',
  'WO_NO_POSTED_REPORT',
  'WO_ALREADY_INSPECTED',
  'WO_HAS_RECEIPT_DOC',
] as const;

export type FqcReceiptBlocker = (typeof FQC_RECEIPT_BLOCKERS)[number];

export interface WorkOrderFqcReceipt {
  readonly ready: boolean;
  /** R-155 S6：缺项码，按固定顺序列出全部命中项；空数组等价于 ready。 */
  readonly blockers: readonly FqcReceiptBlocker[];
  readonly lastGoodQty: number;
  readonly inspections: readonly {
    readonly id: string;
    readonly docNo: string;
    readonly status: string;
    readonly verdict: string | null;
  }[];
  readonly receipts: readonly {
    readonly id: string;
    readonly docNo: string;
    readonly status: string;
  }[];
}

export interface WorkOrderListQuery {
  readonly status?: string;
  readonly salesOrderId?: string;
  readonly productId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly page: number;
  readonly pageSize: number;
}

/** 与服务端 CreateWorkOrderBody 逐键对齐：锁版快照不接受，也不从这里发。 */
export interface CreateWorkOrderInput {
  productId: string;
  planQty: number;
  name?: string | null;
  plannedStartAt?: string | null;
  plannedEndAt?: string | null;
  ownerUserId?: string | null;
  sourceKey?: string | null;
  demandDate?: string | null;
  salesOrderId?: string | null;
  priority?: string | null;
  remark?: string;
  processRouteId?: string | null;
  operations?: readonly { readonly operationId: string; readonly planQty: number }[];
}

/**
 * 服务端 work-orders 路由 RULE_REASON 的全集（R-023 W3-3 与复刻补齐第三批）。
 * 报工页另有 WORK_REPORT_RULE_REASONS；这张清单给 FormDialog 的规则码入口与两语守门共用。
 */
export const WORK_ORDER_RULE_REASONS = [
  'WO_NOT_FOUND',
  'WO_STATE_INVALID',
  'WO_BOM_NOT_EFFECTIVE',
  'WO_NOT_EDITABLE',
  'WO_OPERATION_NOT_IN_ROUTE',
  'WO_INVALID_INPUT',
  'WORK_ORDER_NOT_COPYABLE',
  'INTERNAL_ORDER_NOT_COMPLETED',
  'WO_NO_OPERATIONS',
] as const;

export type WorkOrderRuleReason = (typeof WORK_ORDER_RULE_REASONS)[number];

/** 设计规则码表里 W3-3 的六条，逐条翻成中文；服务端给的 localizedMessage 不在这里兜底。 */
const RULE_KEYS: Readonly<Record<string, string>> = Object.fromEntries(
  WORK_ORDER_RULE_REASONS.map((code) => [code, `workOrders.rules.${code}`]),
);

export function hasRuleMessage(code: string): boolean {
  return RULE_KEYS[code] !== undefined;
}

export function ruleMessage(code: string, t: Translate): string {
  const key = RULE_KEYS[code];
  return key === undefined ? t('workOrders.errors.generic') : t(key);
}

/**
 * 详情读失败与写操作失败都走这里：规则码翻成中文，不能在界面上端出服务端的
 * `Production rule violated: …` 原话；没有规则码的错误再交给通用 errorText。
 */
export function workOrderErrorText(error: unknown, t: Translate): string {
  if (error instanceof ApiClientError) {
    const reason = error.reason ?? '';
    if (reason === 'WO_NOT_FOUND') return t('workOrders.errors.notFound');
    if (hasRuleMessage(reason)) return ruleMessage(reason, t);
  }
  return errorText(error, t);
}

/** 状态只作辅助色，文字徽标始终在；四态之外回中性色，不猜业务含义。 */
export function statusTone(
  status: string,
): 'info' | 'warning' | 'success' | 'neutral' {
  if (status === 'issued') return 'info';
  if (status === 'online') return 'warning';
  if (status === 'completed') return 'success';
  if (status === 'closed') return 'neutral';
  return 'neutral';
}

export function operationTone(
  status: string,
): 'info' | 'warning' | 'success' | 'neutral' {
  if (status === 'issued') return 'info';
  if (status === 'online') return 'warning';
  if (status === 'completed') return 'success';
  return 'neutral';
}

/** 工单详情里四个动作只在对应状态出现；重开是工序级，要求工单在线且该工序已完成。 */
export function workOrderActions(
  status: string,
): readonly ('online' | 'complete' | 'close')[] {
  if (status === 'issued') return ['online'];
  if (status === 'online') return ['complete'];
  if (status === 'completed') return ['close'];
  return [];
}
