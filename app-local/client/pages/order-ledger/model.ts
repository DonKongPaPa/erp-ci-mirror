/**
 * R-064 台账与提醒的只读列。服务端已经算好超期与基准日，页面只显示，不自己比日期。
 * 没有数据源的段三个键都是 null；只有 status 也算 null 段，不拿 0 冒充。
 */
export interface CustomerSummary {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface PersonSummary {
  readonly userId: string;
  readonly name: string;
}

export interface LedgerSegment {
  readonly status: string | null;
  readonly qty: number | null;
  readonly total: number | null;
}

/** R-022 补记：发货段分开带已发、退货、净发三个数。 */
export interface ShippingSegment extends LedgerSegment {
  readonly shippedQty?: number;
  readonly returnedQty?: number;
  readonly netShippedQty?: number;
}

export interface ReviewSegment extends LedgerSegment {
  readonly confirmedDeliveryDate: string | null;
  readonly reviewer: PersonSummary | null;
}

export interface LedgerRow {
  readonly salesOrderId: string;
  readonly orderNo: string;
  readonly orderDate: string;
  readonly status: string;
  readonly customer: CustomerSummary | null;
  readonly projectCode: string | null;
  readonly projectLabel: string | null;
  readonly handler: PersonSummary | null;
  readonly baselineDate: string | null;
  readonly review: ReviewSegment;
  readonly purchase: LedgerSegment;
  readonly production: LedgerSegment;
  readonly receipt: LedgerSegment;
  readonly shipping: ShippingSegment;
  readonly payment: LedgerSegment;
  readonly overdue: boolean;
  readonly overdueDays: number | null;
  readonly upcoming: boolean;
}

export type ReminderKind = 'sales' | 'purchase';

export interface ReminderRow {
  /** 销售行有 salesOrderId；采购行有 purchaseOrderId（RS-HOM-008）。 */
  readonly salesOrderId?: string;
  readonly purchaseOrderId?: string;
  readonly orderNo: string;
  readonly customer: CustomerSummary | null;
  readonly supplier?: string | null;
  readonly baselineDate: string;
  readonly overdueDays: number;
  readonly scope: 'overdue' | 'upcoming';
}

/** 提醒行的来源与单据 id：忽略键按这两样算，销售与采购互不串。 */
export const reminderOrderId = (row: ReminderRow): string =>
  row.purchaseOrderId ?? row.salesOrderId ?? '';

export const isEmptySegment = (segment: LedgerSegment): boolean =>
  segment.status === null && segment.qty === null && segment.total === null;
