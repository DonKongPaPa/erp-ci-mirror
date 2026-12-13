import type { Application } from '@nocobase/app-server/application';
import {
  databaseManagerToken,
  isUniqueConstraintViolation,
  type DatabaseConnection,
  type DatabaseManager,
} from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';

import {
  recordOperation,
  type ChangeEntry,
  type OperationActor,
} from '../helpers/record-operation.js';
import { CODE_PREFIXES, codeServiceToken, type CodeService } from './codes.js';
import {
  AmountRuleError,
  computeHeaderAmounts,
  computeLineAmounts,
  type AmountLineResult,
} from './doc-amounts.js';
import { assertActiveCodes, BizDictRuleError } from './biz-dict.js';
import { partnerNameSubquery, partnerRef } from './partner-refs.js';
import type { LineViolation } from './line-violations.js';
import { legacyLinksOf, type LegacyDocLinkView } from '../legacy-doc-links.js';
import { docFilesToken, type DocFiles, type DocFileView } from './doc-files.js';
import {
  stockMutationsToken,
  type DocReason,
  type DocType,
  type SourceType,
  type StockDocRecord,
  type StockMutations,
} from './inventory.js';

/**
 * R-021/R-022 MVP：采购与销售订单共用的读写服务。两套表、两个资源、两把授权，
 * 但数据形状与流程同构，所以实现只写一遍；调用方用 kind 指明是哪一边。
 *
 * 所有业务校验都在服务层（zod 只挡形状），这样无授权者在路由先拿到 403，
 * 拿到授权的人才有机会看到 404/422 的规则码。数量与金额是 decimal(18,4)，
 * JSON 边界统一转成 number。
 */
export type OrderKind = 'purchase' | 'sales';
export type OrderStatus =
  | 'draft'
  | 'ordered'
  | 'partially_received'
  | 'received'
  | 'partially_shipped'
  | 'shipped'
  | 'cancelled';

export type OrderRuleCode =
  | 'order-not-found'
  // R-068 冻结日：发号器领到迁入旧单已占用的号时，照库存单 STOCK_DOC_NO_TAKEN 回 409。
  | 'purchase-order-no-taken'
  | 'sales-order-no-taken'
  // R-022 第三批 RS-SAL-016：复制专用的两个规则码，不借用通用的 ORDER_NOT_FOUND。
  | 'sales-order-not-found'
  | 'not-copyable'
  | 'not-draft'
  | 'not-cancellable'
  | 'not-issuable'
  | 'line-invalid'
  | 'line-duplicated'
  | 'lines-issued'
  | 'qty-exceeds'
  | 'empty-update'
  | 'partner-not-found'
  | 'partner-not-supplier'
  | 'partner-not-customer'
  | 'partner-inactive'
  | 'item-not-found'
  | 'item-inactive'
  | 'warehouse-not-found'
  | 'warehouse-inactive'
  | 'line-price-invalid'
  | 'discount-invalid'
  | 'dict-code-invalid'
  | 'person-invalid'
  /** 2026-12-04 A 方案：建单只能把经办人写成当前登录人，指定别人一律拒绝。 */
  | 'handler-not-self'
  /** RS-PUR-023：绑定的上游销售订单不存在或不是有效单据。 */
  | 'upstream-order-invalid';

export class OrderRuleError extends Error {
  public constructor(
    readonly code: OrderRuleCode,
    readonly detail?: string,
    readonly violations?: readonly LineViolation[],
  ) {
    super(detail === undefined ? `Order rule violated: ${code}` : `Order rule violated: ${code} (${detail})`);
    this.name = 'OrderRuleError';
  }
}

function fail(code: OrderRuleCode, detail?: string, violations?: readonly LineViolation[]): never {
  throw new OrderRuleError(code, detail, violations);
}

export interface PartnerSummary {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status: 'active' | 'inactive';
}

export interface OrderLineView {
  readonly id: string;
  readonly orderId: string;
  readonly itemId: string;
  readonly qty: number;
  /** 价格与金额只在持有 viewPrice 时出现在响应里；键不出现而不是 null。 */
  readonly price?: number | null;
  readonly taxExcludedPrice?: number | null;
  readonly taxExcludedAmount?: number | null;
  readonly taxAmount?: number | null;
  readonly taxIncludedAmount?: number | null;
  readonly taxRate?: number | null;
  readonly deliveryDate: string | null;
  readonly note: string | null;
  /** RS-SAL-005：单位关系 / 基本单位数量 / 辅助单位，只记录，不参与数量与金额。 */
  readonly unitRelation: string | null;
  readonly baseQty: number | null;
  readonly auxUnit: string | null;
  readonly remainingQty: number;
  readonly receivedQty?: number;
  readonly shippedQty?: number;
}

export interface PersonRef {
  readonly userId: string;
  readonly name: string;
}

export interface OrderHeaderView {
  readonly id: string;
  readonly orderNo: string;
  readonly orderDate: string;
  readonly status: OrderStatus;
  readonly remark: string;
  readonly submittedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** R-068：迁移档案来源；原生单为空。 */
  readonly sourceSystem: string | null;
  readonly sourceKey: string | null;
  readonly supplierId?: string;
  readonly customerId?: string;
  readonly warehouseId: string | null;
  readonly contactName: string | null;
  readonly contactPhone: string | null;
  readonly deliveryAddress: string | null;
  readonly settlementCode: string | null;
  readonly projectCode: string | null;
  readonly customerOrderNo?: string | null;
  /** R-021 波 1 加片：请购单回链，只对生成出来的采购订单有值。 */
  readonly purchaseRequestId?: string | null;
  /** D-077：来源请购单的单据号；没有来源的订单响应里没有这个键。 */
  readonly purchaseRequestDocNo?: string;
  /** RS-PUR-023：采购绑定的上游销售订单（id 与单号）；销售侧没有这两个键。 */
  readonly upstreamSalesOrderId?: string | null;
  readonly upstreamSalesOrderNo?: string | null;
  /** RS-PUR-023：打印记录状态，不是真的打印；老单据读回也是 unprinted。 */
  readonly printStatus?: 'unprinted' | 'printed';
  readonly handlerUserId: string | null;
  /** R-022 复刻波 1：报价转出的订单才有值；老订单是 null。 */
  readonly quotationId?: string | null;
  readonly totalQty: number | null;
  readonly latestDeliveryDate: string | null;
  /** R-022 复刻补齐第 4 条：销售订单的币种与两个窄状态；采购侧没有这几个键。 */
  readonly currencyCode?: string | null;
  readonly receiptStatus?: ReceiptStatus;
  readonly invoiceStatus?: InvoiceStatus;
  /** R-022 复刻补齐（第三批）RS-SAL-004：销售方字典码与名称；采购侧没有这两个键。 */
  readonly salesPartyCode?: string | null;
  readonly salesParty?: { readonly code: string; readonly name: string } | null;
  /** 以下键只在持有 viewPrice 时出现。 */
  readonly discountAmount?: number;
  readonly taxIncludedTotal?: number | null;
  readonly taxExcludedTotal?: number | null;
  readonly taxTotal?: number | null;
  readonly payableTotal?: number | null;
  readonly paidAmount: number;
  readonly invoicedAmount: number;
  /** R-065 复刻波 2：销售订单详情多一个已收金额；采购订单响应不变。 */
  readonly receivedAmount?: number;
}

export interface PurchaseOrderRecord extends OrderHeaderView {
  readonly supplierId: string;
  readonly supplier: PartnerSummary | null;
  /** R-022 复刻补齐第 4 条返工：handler 只在详情回，列表不回（契约）。 */
  readonly handler: PersonRef | null;
  /** 2026-12-04：实际录入人，与业务经办人分开回；同样只在详情回。 */
  readonly createdBy: PersonRef | null;
  readonly lines: readonly OrderLineView[];
  readonly files?: readonly DocFileView[];
  readonly legacyLinks?: readonly LegacyDocLinkView[];
}
export interface SalesOrderRecord extends OrderHeaderView {
  readonly customerId: string;
  readonly customer: PartnerSummary | null;
  /** R-022 复刻补齐第 4 条返工：handler 只在详情回，列表不回（契约）。 */
  readonly handler: PersonRef | null;
  /** 2026-12-04：实际录入人，与业务经办人分开回；同样只在详情回。 */
  readonly createdBy: PersonRef | null;
  readonly lines: readonly OrderLineView[];
  readonly files?: readonly DocFileView[];
  readonly legacyLinks?: readonly LegacyDocLinkView[];
}
export type OrderRecord = PurchaseOrderRecord | SalesOrderRecord;

/** 列表行不带明细与往来单位摘要。 */
export interface OrderItemSummary {
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unitCode: string;
}
/** 列表行不带明细，只带去重后的物品概要。 */
export type OrderSummary = OrderHeaderView & {
  readonly itemSummary: readonly OrderItemSummary[];
  /** R-022 复刻补齐第 4 条：销售列表行的客户摘要只回三列；采购侧没有这个键。 */
  readonly customer?: { readonly id: string; readonly code: string; readonly name: string } | null;
};

/** R-022 复刻补齐第 4 条：页脚的本页合计 / 全部合计；没有 viewPrice 时只回 count。 */
export interface OrderListSummary {
  readonly pageTotal?: number;
  readonly allTotal?: number;
  readonly count: number;
}

export interface PageQuery {
  readonly page: number;
  readonly pageSize: number;
}
export interface OrderListQuery extends PageQuery {
  readonly status?: OrderStatus;
  readonly q?: string;
  readonly partnerId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly dateField?: 'orderDate';
  readonly projectCode?: string;
  readonly handlerUserId?: string;
  readonly deliveryFrom?: string;
  readonly deliveryTo?: string;
  /** R-022 复刻补齐第 4 条：下列筛选只在销售订单上生效，采购侧不传。 */
  readonly itemId?: string;
  readonly receiptStatus?: ReceiptStatus;
  readonly invoiceStatus?: InvoiceStatus;
  readonly settlementCode?: string;
  readonly currencyCode?: string;
  /** R-022 复刻补齐（第三批）RS-SAL-004：按销售方字典码筛选，只在销售订单上生效。 */
  readonly salesPartyCode?: string;
  /** RS-SAL-019②：列名与前端 DataTable 列 id 同名，只有销售列表传它。 */
  readonly sort?: 'orderNo' | 'orderDate' | 'payableTotal';
  readonly order?: 'asc' | 'desc';
  /** R-071 条目 5：仓管选单的窄读筛选；普通列表端点不读这四个键。 */
  readonly orderNo?: string;
  readonly itemCode?: string;
  readonly itemName?: string;
  readonly spec?: string;
}

/** RS-SAL-019②：只接受表头真实存在的列，和 zod 枚举一一对应。 */
const LIST_SORT_COLUMNS: Readonly<Record<NonNullable<OrderListQuery['sort']>, string>> = {
  orderNo: 'order_no',
  orderDate: 'order_date',
  payableTotal: 'payable_total',
};

/** R-022 复刻补齐第 4 条：按已出库数量与已开票金额算出的两个窄状态。 */
export type ReceiptStatus = 'none' | 'partial' | 'done';
export type InvoiceStatus = 'none' | 'partial' | 'done';
export interface Page<T> {
  readonly items: readonly T[];
  readonly total: number;
}

/** 仓管「从订单选择」的窄形状：没有价格、金额、备注、经办人、项目、优惠。 */
export interface NarrowOrderLine {
  readonly id: string;
  readonly orderId: string;
  readonly itemId: string;
  readonly qty: number;
  readonly remainingQty: number;
  readonly receivedQty?: number;
  readonly shippedQty?: number;
  readonly deliveryDate: string | null;
  readonly item: {
    readonly id: string; readonly code: string; readonly name: string;
    readonly spec: string | null; readonly unitCode: string;
  };
}
export interface NarrowOrder {
  readonly id: string;
  readonly orderNo: string;
  readonly orderDate: string;
  readonly status: string;
  readonly warehouseId: string | null;
  readonly latestDeliveryDate: string | null;
  readonly contactName: string | null;
  readonly contactPhone: string | null;
  readonly supplier?: NarrowPartner | null;
  readonly customer?: NarrowPartner | null;
  /** R-071 条目 5：列表的物品概要四键数组，由仍有剩余的行联物料拼出。 */
  readonly itemSummary: readonly OrderItemSummary[];
  readonly lines: readonly NarrowOrderLine[];
}
interface NarrowItemRow {
  id: string; code: string; name: string; spec: string | null; unit_code: string;
}

export interface NarrowPartner {
  readonly id: string; readonly code: string; readonly name: string;
  readonly contactName: string | null; readonly phone: string | null;
}

export interface LineInput {
  readonly itemId: string;
  readonly qty: number;
  readonly price?: number | null;
  readonly taxExcludedPrice?: number | null;
  readonly taxRate?: number | null;
  readonly deliveryDate?: string | null;
  readonly note?: string | null;
  /** RS-SAL-005：单位关系 / 基本单位数量 / 辅助单位，只记录，不参与数量与金额。 */
  readonly unitRelation?: string | null;
  readonly baseQty?: number | null;
  readonly auxUnit?: string | null;
}
interface HeaderExtraInput {
  readonly warehouseId?: string | null;
  readonly contactName?: string | null;
  readonly contactPhone?: string | null;
  readonly deliveryAddress?: string | null;
  readonly settlementCode?: string | null;
  readonly projectCode?: string | null;
  readonly customerOrderNo?: string | null;
  readonly purchaseRequestId?: string | null;
  /** RS-PUR-023：只有采购订单接这个键；销售路由的 schema 不收。 */
  readonly upstreamSalesOrderId?: string | null;
  readonly handlerUserId?: string | null;
  readonly discountAmount?: number;
  readonly fileIds?: readonly string[];
  /** R-022 复刻波 1：只有报价单转出的订单有值；转单在同一个事务里带进来。 */
  readonly quotationId?: string | null;
}
export interface CreateOrderInput extends HeaderExtraInput {
  readonly partnerId: string;
  readonly orderDate: string;
  readonly remark?: string;
  readonly lines: readonly LineInput[];
  /** R-022 复刻补齐（第三批）RS-SAL-004：只有销售订单接这个键，采购路由的 schema 不收。 */
  readonly salesPartyCode?: string | null;
}
/** R-022 第三批 RS-SAL-016：复制请求体只接受一个新日期；不传沿用源单日期。 */
export interface CopyOrderInput {
  readonly orderDate?: string;
}
export interface UpdateOrderInput extends HeaderExtraInput {
  readonly partnerId?: string;
  readonly orderDate?: string;
  readonly remark?: string;
  readonly lines?: readonly LineInput[];
  /** R-022 复刻补齐（第三批）RS-SAL-004：只有销售订单接这个键，采购路由的 schema 不收。 */
  readonly salesPartyCode?: string | null;
}
export interface IssueLineInput {
  readonly lineId: string;
  readonly qty: number;
}
export interface IssueInput {
  readonly warehouseId: string;
  readonly lines?: readonly IssueLineInput[];
}

interface OrderConfig {
  readonly headerCollection: string;
  readonly headerTable: string;
  readonly lineCollection: string;
  readonly lineTable: string;
  readonly headerPartner: string;
  readonly partnerKey: 'supplier' | 'customer';
  readonly partnerFlag: 'is_supplier' | 'is_customer';
  readonly wrongPartner: 'partner-not-supplier' | 'partner-not-customer';
  readonly prefix: string;
  readonly progressColumn: 'received_qty' | 'shipped_qty';
  readonly progressKey: 'receivedQty' | 'shippedQty';
  readonly completeStatus: 'received' | 'shipped';
  readonly partialStatus: 'partially_received' | 'partially_shipped';
  readonly issuable: readonly OrderStatus[];
  readonly docType: DocType;
  readonly reason: DocReason;
  readonly sourceType: SourceType;
}

const CONFIG: Readonly<Record<OrderKind, OrderConfig>> = {
  purchase: {
    headerCollection: 'purchaseOrders',
    headerTable: 'purchase_orders',
    lineCollection: 'purchaseOrderLines',
    lineTable: 'purchase_order_lines',
    headerPartner: 'supplier_id',
    partnerKey: 'supplier',
    partnerFlag: 'is_supplier',
    wrongPartner: 'partner-not-supplier',
    prefix: CODE_PREFIXES.purchaseOrder,
    progressColumn: 'received_qty',
    progressKey: 'receivedQty',
    completeStatus: 'received',
    partialStatus: 'partially_received',
    issuable: ['ordered', 'partially_received'],
    docType: 'in',
    reason: 'purchase_receipt',
    sourceType: 'purchase_order',
  },
  sales: {
    headerCollection: 'salesOrders',
    headerTable: 'sales_orders',
    lineCollection: 'salesOrderLines',
    lineTable: 'sales_order_lines',
    headerPartner: 'customer_id',
    partnerKey: 'customer',
    partnerFlag: 'is_customer',
    wrongPartner: 'partner-not-customer',
    prefix: CODE_PREFIXES.salesOrder,
    progressColumn: 'shipped_qty',
    progressKey: 'shippedQty',
    completeStatus: 'shipped',
    partialStatus: 'partially_shipped',
    issuable: ['ordered', 'partially_shipped'],
    docType: 'out',
    reason: 'sales_issue',
    sourceType: 'sales_order',
  },
};

const iso = (value: string | Date | null | undefined): string | null =>
  value === null || value === undefined
    ? null
    : value instanceof Date
      ? value.toISOString()
      : String(value);
const num = (value: unknown): number => Number(value);

const nullIfDay = (value: string | Date | null): string | null =>
  value === null ? null : dayString(value);

/** pg 把 DATE 读成本地零点的 Date；用本地年月日取回 YYYY-MM-DD，不受进程时区偏移影响。 */
const dayString = (value: string | Date): string => {
  if (typeof value === 'string') return value.slice(0, 10);
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${value.getFullYear()}-${month}-${day}`;
};

async function countOf(base: Knex.QueryBuilder): Promise<number> {
  const row = (await base.clone().clear('select').count('* as count').first()) as
    | { count?: string | number }
    | undefined;
  return Number(row?.count ?? 0);
}

interface HeaderRow {
  id: string;
  order_no: string;
  supplier_id: string | null;
  customer_id: string | null;
  order_date: string | Date;
  status: string;
  remark: string;
  created_by_id: string;
  submitted_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
  source_system: string | null;
  source_key: string | null;
  paid_amount: string | number;
  invoiced_amount: string | number;
  received_amount?: string | number;
  warehouse_id: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  delivery_address: string | null;
  settlement_code: string | null;
  project_code: string | null;
  customer_order_no?: string | null;
  purchase_request_id: string | null;
  upstream_sales_order_id: string | null;
  print_status: 'unprinted' | 'printed';
  handler_user_id: string | null;
  quotation_id?: string | null;
  currency_code?: string | null;
  sales_party_code?: string | null;
  discount_amount: string | number;
  total_qty: string | number | null;
  tax_included_total: string | number | null;
  tax_excluded_total: string | number | null;
  tax_total: string | number | null;
  payable_total: string | number | null;
  latest_delivery_date: string | Date | null;
}
interface LineRow {
  id: string;
  order_id: string;
  item_id: string;
  qty: string | number;
  price: string | number | null;
  received_qty: string | number;
  shipped_qty: string | number;
  legacy_received_qty?: string | number | null;
  legacy_shipped_qty?: string | number | null;
  delivery_date: string | Date | null;
  tax_rate: string | number | null;
  tax_excluded_price: string | number | null;
  tax_excluded_amount: string | number | null;
  tax_amount: string | number | null;
  tax_included_amount: string | number | null;
  note: string | null;
  unit_relation?: string | null;
  base_qty?: string | number | null;
  aux_unit?: string | null;
}
interface UserRow { id: string; name: string | null; }
interface PartnerRow {
  id: string;
  code: string;
  name: string;
  status: string;
  is_supplier: boolean;
  is_customer: boolean;
}
interface TotalRow {
  item_id: string;
  qty: string | number;
}

/** 列表的「物品概要」：本单明细物品去重，按编码排序；明细整单替换后随之变化。 */
async function itemSummariesOf(
  knex: Knex,
  lineTable: string,
  orderIds: readonly string[],
): Promise<Map<string, readonly OrderItemSummary[]>> {
  if (orderIds.length === 0) return new Map();
  const rows = (await knex(`${lineTable} as l`)
    .join('items as i', 'i.id', 'l.item_id')
    .select(
      'l.order_id as order_id',
      'i.code as code',
      'i.name as name',
      'i.spec as spec',
      'i.unit_code as unit_code',
    )
    .whereIn('l.order_id', [...orderIds])
    .orderBy('i.code', 'asc')) as {
    readonly order_id: string;
    readonly code: string;
    readonly name: string;
    readonly spec: string | null;
    readonly unit_code: string;
  }[];
  const map = new Map<string, OrderItemSummary[]>();
  for (const row of rows) {
    const list = map.get(row.order_id) ?? [];
    if (!list.some((item) => item.code === row.code)) {
      list.push({ code: row.code, name: row.name, spec: row.spec, unitCode: row.unit_code });
    }
    map.set(row.order_id, list);
  }
  return map;
}

/**
 * R-022 复刻补齐第 4 条：每单的已出库状态，按明细的 shipped_qty 与 qty 汇总。
 * 全部行都发完是 done，任何一行发过是 partial，其余是 none。
 */
async function receiptStatusesOf(
  knex: Knex,
  lineTable: string,
  orderIds: readonly string[],
): Promise<Map<string, ReceiptStatus>> {
  if (orderIds.length === 0) return new Map();
  const rows = await knex<{
    readonly order_id: string;
    readonly qty: string | number | null;
    readonly shipped: string | number | null;
  }>(lineTable)
    .select('order_id')
    .sum({ qty: 'qty' })
    .sum({ shipped: 'shipped_qty' })
    .whereIn('order_id', [...orderIds])
    .groupBy('order_id');
  return new Map(rows.map((row) => {
    const qty = Number(row.qty ?? 0);
    const shipped = Number(row.shipped ?? 0);
    const status: ReceiptStatus = shipped <= 0
      ? 'none'
      : shipped >= qty
        ? 'done'
        : 'partial';
    return [row.order_id, status] as const;
  }));
}

/** 已开票状态：0 是 none；达到优惠后金额是 done；其余（含总额未知）是 partial。 */
function invoiceStatusOf(invoiced: number, payable: number | null): InvoiceStatus {
  if (invoiced <= 0) return 'none';
  if (payable !== null && payable > 0 && invoiced >= payable) return 'done';
  return 'partial';
}

/** 列表客户摘要只回三列；名称从实体表取，编码从客户档案取（R-096 的拆表形状）。 */
async function customerSummariesOf(
  knex: Knex,
  customerIds: readonly (string | null)[],
): Promise<Map<string, { id: string; code: string; name: string }>> {
  const ids = [...new Set(customerIds.filter(
    (id): id is string => typeof id === 'string' && id !== '',
  ))];
  const map = new Map<string, { id: string; code: string; name: string }>();
  for (const id of ids) {
    const row = await partnerRef(knex, 'customers', id);
    if (row !== undefined) map.set(id, { id: row.id, code: row.code, name: row.name });
  }
  return map;
}

/**
 * RS-SAL-004：销售方只存字典码，名称读 `sales_party` 字典。
 * 字典里查不到（被停用或删掉）时按设计回落成码本身，页面不显示空白。
 */
async function salesPartiesOf(
  knex: Knex,
  codes: readonly (string | null | undefined)[],
): Promise<Map<string, { code: string; name: string }>> {
  const wanted = [...new Set(codes.filter(
    (code): code is string => typeof code === 'string' && code !== '',
  ))];
  if (wanted.length === 0) return new Map();
  const rows = await knex<{ dict_type: string; code: string; name: string }>('biz_dict_entries')
    .select('code', 'name')
    .where({ dict_type: 'sales_party' })
    .whereIn('code', wanted);
  return new Map(rows.map((row) => [row.code, { code: row.code, name: row.name }]));
}

function salesPartyView(
  code: string | null | undefined,
  parties: ReadonlyMap<string, { code: string; name: string }>,
): { code: string; name: string } | null {
  if (code === null || code === undefined || code === '') return null;
  return parties.get(code) ?? { code, name: code };
}

function headerView(
  kind: OrderKind,
  row: HeaderRow,
  withPrice: boolean,
): OrderHeaderView {
  const common = {
    id: row.id,
    orderNo: row.order_no,
    orderDate: dayString(row.order_date),
    status: row.status as OrderStatus,
    remark: row.remark,
    submittedAt: iso(row.submitted_at),
    createdAt: String(iso(row.created_at)),
    updatedAt: String(iso(row.updated_at)),
    sourceSystem: row.source_system ?? null,
    sourceKey: row.source_key ?? null,
    warehouseId: row.warehouse_id ?? null,
    contactName: row.contact_name ?? null,
    contactPhone: row.contact_phone ?? null,
    deliveryAddress: row.delivery_address ?? null,
    settlementCode: row.settlement_code ?? null,
    projectCode: row.project_code ?? null,
    handlerUserId: row.handler_user_id ?? null,
    totalQty: row.total_qty === null || row.total_qty === undefined ? null : num(row.total_qty),
    latestDeliveryDate: row.latest_delivery_date === null || row.latest_delivery_date === undefined
      ? null
      : dayString(row.latest_delivery_date),
    ...(withPrice
      ? {
          discountAmount: num(row.discount_amount ?? 0),
          taxIncludedTotal: row.tax_included_total === null || row.tax_included_total === undefined ? null : num(row.tax_included_total),
          taxExcludedTotal: row.tax_excluded_total === null || row.tax_excluded_total === undefined ? null : num(row.tax_excluded_total),
          taxTotal: row.tax_total === null || row.tax_total === undefined ? null : num(row.tax_total),
          payableTotal: row.payable_total === null || row.payable_total === undefined ? null : num(row.payable_total),
          // 已收 / 已开票也是金额：没有 viewPrice 的会话看不到这两个键。
          paidAmount: num(row.paid_amount ?? 0),
          invoicedAmount: num(row.invoiced_amount ?? 0),
        }
      : {}),
  };
  const view = kind === 'purchase'
    ? {
      ...common,
      supplierId: row.supplier_id ?? '',
      purchaseRequestId: row.purchase_request_id ?? null,
      upstreamSalesOrderId: row.upstream_sales_order_id ?? null,
      printStatus: row.print_status,
    }
    : {
      ...common,
      customerId: row.customer_id ?? '',
      customerOrderNo: row.customer_order_no ?? null,
      // R-022 复刻补齐第 4 条：币种只留一枚列，老单据没有值就是 null。
      currencyCode: row.currency_code ?? null,
      // R-022 复刻补齐（第三批）RS-SAL-004：销售方只存字典码；名称由调用方联字典补。
      salesPartyCode: row.sales_party_code ?? null,
      ...(withPrice ? { receivedAmount: num(row.received_amount ?? 0) } : {}),
      // R-022 复刻波 1：没有来源的空值保持 null，老客户端形状不变（多一个空键）。
      quotationId: row.quotation_id ?? null,
    };
  // 没有 viewPrice 时 paidAmount / invoicedAmount / receivedAmount 不在对象里；
  // 调用方按「键可能缺」处理，不能拿空值当 0。
  return view as OrderHeaderView;
}

/** 只回账号标识与姓名；人员信息不进接口，邮箱、手机号一概不读。 */
async function handlersOf(
  knex: Knex,
  userIds: readonly (string | null)[],
): Promise<Map<string, PersonRef>> {
  const ids = [...new Set(userIds.filter((id): id is string => typeof id === 'string' && id !== ''))];
  if (ids.length === 0) return new Map();
  const rows = await knex<UserRow>('user').select('id', 'name').whereIn('id', ids);
  return new Map(rows.map((row) => [row.id, { userId: row.id, name: row.name ?? row.id }]));
}

function partnerView(
  row: Pick<PartnerRow, 'id' | 'code' | 'name' | 'status'> | undefined,
): PartnerSummary | null {
  return row === undefined ? null : {
    id: row.id,
    code: row.code,
    name: row.name,
    status: row.status as PartnerSummary['status'],
  };
}

function baselineOf(kind: OrderKind, line: LineRow): number {
  return num(kind === 'purchase' ? line.legacy_received_qty : line.legacy_shipped_qty);
}

function remainingOfLine(kind: OrderKind, line: LineRow, issued: Map<string, number>): number {
  return Math.max(0, num(line.qty) - baselineOf(kind, line) - (issued.get(line.item_id) ?? 0));
}

function lineView(
  kind: OrderKind,
  row: LineRow,
  remaining: number,
  withPrice: boolean,
): OrderLineView {
  const common = {
    id: row.id,
    orderId: row.order_id,
    itemId: row.item_id,
    qty: num(row.qty),
    deliveryDate: row.delivery_date === null || row.delivery_date === undefined
      ? null
      : dayString(row.delivery_date),
    note: row.note ?? null,
    unitRelation: row.unit_relation ?? null,
    baseQty: row.base_qty === null || row.base_qty === undefined ? null : num(row.base_qty),
    auxUnit: row.aux_unit ?? null,
    taxRate: row.tax_rate === null || row.tax_rate === undefined ? null : num(row.tax_rate),
    remainingQty: remaining,
    ...(withPrice
      ? {
          price: row.price === null || row.price === undefined ? null : num(row.price),
          taxExcludedPrice: row.tax_excluded_price === null || row.tax_excluded_price === undefined ? null : num(row.tax_excluded_price),
          taxExcludedAmount: row.tax_excluded_amount === null || row.tax_excluded_amount === undefined ? null : num(row.tax_excluded_amount),
          taxAmount: row.tax_amount === null || row.tax_amount === undefined ? null : num(row.tax_amount),
          taxIncludedAmount: row.tax_included_amount === null || row.tax_included_amount === undefined ? null : num(row.tax_included_amount),
        }
      : {}),
  };
  if (kind === 'purchase') {
    return { ...common, receivedQty: num(row.received_qty) };
  }
  return { ...common, shippedQty: num(row.shipped_qty) };
}

function validateLines(lines: readonly LineInput[]): void {
  if (lines.length === 0) return fail('line-invalid', 'empty');
  const seen = new Set<string>();
  const invalid: LineViolation[] = [];
  const duplicated: LineViolation[] = [];
  let duplicateDetail: string | undefined;
  for (const [index, line] of lines.entries()) {
    const row = index + 1;
    const badItem = typeof line.itemId !== 'string' || line.itemId.trim() === '';
    const badQty = typeof line.qty !== 'number' || !Number.isFinite(line.qty) || line.qty <= 0;
    const badPrice = line.price !== undefined && line.price !== null &&
      (!Number.isFinite(line.price) || line.price < 0);
    const badBaseQty = line.baseQty !== undefined && line.baseQty !== null &&
      !Number.isFinite(line.baseQty);
    if (badItem) invalid.push({ line: row, field: 'item' });
    if (badQty) invalid.push({ line: row, field: 'qty' });
    if (badPrice) invalid.push({ line: row, field: 'price' });
    if (badBaseQty) invalid.push({ line: row, field: 'baseQty' });
    if (!badItem && seen.has(line.itemId)) {
      duplicated.push({ line: row, field: 'item' });
      duplicateDetail ??= line.itemId;
    }
    if (!badItem) seen.add(line.itemId);
  }
  if (invalid.length > 0 || duplicated.length > 0) {
    const violations = [...invalid, ...duplicated];
    return invalid.length > 0
      ? fail('line-invalid', undefined, violations)
      : fail('line-duplicated', duplicateDetail, violations);
  }
}

async function assertItemsActive(knex: Knex, itemIds: readonly string[]): Promise<void> {
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) return;
  const rows = await knex<{ id: string; status: string }>('items')
    .select('id', 'status')
    .whereIn('id', ids);
  const found = new Map(rows.map((row) => [row.id, row.status]));
  for (const id of ids) {
    if (!found.has(id)) return fail('item-not-found', id);
    if (found.get(id) !== 'active') return fail('item-inactive', id);
  }
}

/** 金额与字典校验的调用方统一映射成自己的规则码，不复制算法。 */
function amountError(error: unknown): never {
  if (error instanceof AmountRuleError) fail(error.code, error.detail);
  throw error;
}

function computedAmounts(
  lines: readonly LineInput[],
): readonly AmountLineResult[] {
  try {
    return lines.map((line) => computeLineAmounts({
      qty: line.qty,
      price: line.price,
      taxExcludedPrice: line.taxExcludedPrice,
      taxRate: line.taxRate,
    }));
  } catch (error) {
    return amountError(error);
  }
}

function headerTotals(
  lines: readonly AmountLineResult[],
  discount: number,
) {
  try {
    return computeHeaderAmounts(lines, discount);
  } catch (error) {
    return amountError(error);
  }
}

function latestOf(lines: readonly LineInput[]): string | null {
  const days = lines
    .map((line) => line.deliveryDate)
    .filter((day): day is string => typeof day === 'string' && day !== '');
  return days.length === 0 ? null : days.reduce((a, b) => (a > b ? a : b));
}

async function assertOrderDicts(
  tx: DatabaseConnection,
  settlementCode?: string | null,
  projectCode?: string | null,
): Promise<void> {
  try {
    if (settlementCode) await assertActiveCodes(tx, 'settlement', [settlementCode]);
    if (projectCode) await assertActiveCodes(tx, 'project', [projectCode]);
  } catch (error) {
    if (error instanceof BizDictRuleError) fail('dict-code-invalid', error.code);
    throw error;
  }
}

/**
 * RS-SAL-004：销售方存 `sales_party` 字典码；给了值就必须是字典里在用的项。
 * 空值表示未填，直接放行（字典本身可以为空）。
 */
async function assertSalesPartyCode(
  tx: DatabaseConnection,
  code?: string | null,
): Promise<void> {
  if (code === undefined || code === null || code === '') return;
  try {
    await assertActiveCodes(tx, 'sales_party', [code]);
  } catch (error) {
    if (error instanceof BizDictRuleError) fail('dict-code-invalid', error.code);
    throw error;
  }
}

/** 经办人显式给出时必须是 R-011 的在职员工。 */
async function requireActivePerson(knex: Knex, userId: string): Promise<void> {
  const row = await knex<{ user_id: string; status: string }>('employees')
    .select('status')
    .where({ user_id: userId })
    .first();
  if (row === undefined || row.status !== 'active') fail('person-invalid', userId);
}

/** 缺省经办人：登录人是在职员工才填，否则留空，不写一个后面过不了校验的值。 */
async function isActivePerson(knex: Knex, userId: string): Promise<boolean> {
  const row = await knex<{ user_id: string; status: string }>('employees')
    .select('user_id').where({ user_id: userId, status: 'active' }).first();
  return row !== undefined;
}

/** 未作废库存单据已占用的数量；过账后行仍在，所以不会与 receivedQty 双重扣减。 */
async function issuedByItem(
  knex: Knex,
  kind: OrderKind,
  orderId: string,
): Promise<Map<string, number>> {
  const result = await knex.raw<{ rows?: readonly TotalRow[] }>(
    `select l.item_id, sum(l.qty) as qty
       from stock_doc_lines l
       join stock_docs d on d.id = l.doc_id
      where d.source_type = ? and d.source_id = ? and d.status <> 'void'
      group by l.item_id`,
    [CONFIG[kind].sourceType, orderId],
  );
  return new Map((result.rows ?? []).map((row) => [row.item_id, Number(row.qty)]));
}

export interface OrderReader {
  list(kind: OrderKind, query: OrderListQuery, withPrice?: boolean): Promise<Page<OrderSummary>>;
  summary(kind: OrderKind, query: OrderListQuery, withPrice?: boolean): Promise<OrderListSummary>;
  detail(kind: OrderKind, id: string, withPrice?: boolean): Promise<OrderRecord | undefined>;
  receivable(kind: OrderKind, query: OrderListQuery): Promise<Page<NarrowOrder>>;
  purchaseOptions(query: PurchaseOptionsQuery): Promise<Page<PurchaseOption>>;
}

/** R-021 条目 8：从销售订单选择采购明细的窄读入参。 */
export interface PurchaseOptionsQuery extends PageQuery {
  readonly orderNo?: string;
  readonly from?: string;
  readonly to?: string;
}
export interface PurchaseOptionLine {
  readonly itemId: string;
  readonly itemCode: string;
  readonly itemName: string;
  readonly spec: string | null;
  readonly unitCode: string;
  readonly qty: number;
}
/** 采购选料只回单号、日期、物品与数量；没有客户、价格、金额与联系方式。 */
export interface PurchaseOption {
  readonly id: string;
  readonly orderNo: string;
  readonly orderDate: string;
  readonly itemSummary: readonly OrderItemSummary[];
  readonly lines: readonly PurchaseOptionLine[];
}

/** R-079 接入批次①：字段口径与登记表逐行一致；联系方式只记「改过」。 */
const HEAD_WHITELIST = [
  'orderDate', 'remark', 'warehouseId', 'projectCode',
  'settlementCode', 'customerOrderNo', 'discountAmount',
  // RS-SAL-004：销售方码进操作记录（只记改过 / 改成什么）。
  'salesPartyCode',
] as const;
const SENSITIVE_FIELDS = ['contactPhone', 'deliveryAddress', 'contactName', 'handlerUserId'] as const;
/**
 * 2026-12-04 审计漏洞：建单只能由本人录（POST 指定别人 422，见 A 方案）；编辑时允许
 * 有 proxyEntry 授权的人改经办人，但「谁实际改的」与「业务上记在谁名下」必须是两条可查的身份。
 * 经办人本身是敏感字段，只记「改过」；这条单独的痕迹记操作人、业务经办人（以及改人时的旧经办人），
 * 不记电话、邮箱这类人员详细。改人时新经办人可以为空（清空），此时 handler 为 null。
 */
const HANDLER_PROXY_FIELD = 'handlerProxy';
function proxyEntry(
  actor: OperationActor,
  handler: PersonRef | null,
  mode: 'proxy-entry' | 'handler-change',
  before?: PersonRef | null,
): ChangeEntry {
  return {
    field: HANDLER_PROXY_FIELD,
    ...(before === undefined ? {} : { before }),
    after: { mode, actor, handler },
  };
}
const STATUS_WHITELIST = ['status', 'submittedAt'] as const;
/** RS-PUR-023：打印状态是记录状态，操作记录里只记这一项。 */
const PRINT_WHITELIST = ['printStatus'] as const;

/** 操作人姓名按 byUserId 在同一事务里查快照，不扩路由层的授权。 */
async function operationActor(knex: Knex, userId: string): Promise<OperationActor> {
  const row = await knex<{ name: string | null }>('user')
    .select('name').where('id', userId).first();
  return { actorId: userId, actorName: row?.name ?? userId };
}

export interface OrderMutations {
  /** 传入事务时复用调用方的事务（转单需要同一事务）；普通建单不传。 */
  create(
    kind: OrderKind, input: CreateOrderInput, byUserId: string,
    transaction?: DatabaseConnection, requestId?: string, reason?: string,
  ): Promise<OrderRecord>;
  update(kind: OrderKind, id: string, input: UpdateOrderInput, byUserId?: string, requestId?: string): Promise<OrderRecord>;
  /** RS-SAL-016：只复制本单的表头与明细到一张新草稿；下游、金额、附件、来源键与操作记录都不带。 */
  copy(kind: OrderKind, id: string, input: CopyOrderInput, byUserId: string, requestId: string): Promise<OrderRecord>;
  submit(kind: OrderKind, id: string, byUserId: string, requestId: string): Promise<OrderRecord>;
  cancel(kind: OrderKind, id: string, byUserId: string, requestId: string, reason?: string): Promise<OrderRecord>;
  /** RS-PUR-023：只把采购订单的打印记录状态置为 printed，不触发任何打印。 */
  markPrinted(kind: OrderKind, id: string, byUserId: string, requestId: string): Promise<OrderRecord>;
  issue(
    kind: OrderKind,
    id: string,
    input: IssueInput,
    byUserId: string,
    requestId: string,
  ): Promise<StockDocRecord>;
}

export class DatabaseOrderReader implements OrderReader {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly docFiles: DocFiles,
  ) {}

  private async knex(): Promise<Knex> {
    return await this.database.connection().client<Knex>();
  }

  /**
   * RS-SAL-019②：排序在取页前的 SQL 里做，分页之后在内存里排会漏掉别页的行。
   * 采购端点没有这个入参，仍保持原来的创建时间倒序。空金额两个方向都排最后。
   */
  private applyListOrder<TRecord extends object = Record<string, unknown>, TResult = unknown[]>(
    builder: Knex.QueryBuilder<TRecord, TResult>,
    kind: OrderKind,
    query: OrderListQuery,
  ): Knex.QueryBuilder<TRecord, TResult> {
    const column = kind === 'sales' && query.sort !== undefined
      ? LIST_SORT_COLUMNS[query.sort]
      : undefined;
    if (column !== undefined) void builder.orderBy(column, query.order ?? 'desc', 'last');
    // 同值按创建时间倒序、id 升序收口，和改动前的默认顺序一致。
    void builder.orderBy('created_at', 'desc').orderBy('id', 'asc');
    return builder;
  }

  /** 列表与页脚合计共用同一组筛选：任何一处改条件，两边一起变。 */
  private listBase(knex: Knex, kind: OrderKind, query: OrderListQuery) {
    const config = CONFIG[kind];
    return knex<HeaderRow>(config.headerTable).modify((builder) => {
      if (query.status !== undefined) void builder.where('status', query.status);
      if (query.partnerId !== undefined) void builder.where(config.headerPartner, query.partnerId);
      if (query.q !== undefined && query.q !== '') {
        const term = query.q;
        void builder.where((inner) => {
          inner
            .whereILike('order_no', `%${term}%`)
            .orWhereILike('remark', `%${term}%`)
            .orWhereExists(partnerNameSubquery(
              knex,
              kind === 'purchase' ? 'suppliers' : 'customers',
              `${config.headerTable}.${config.headerPartner}`,
              term,
            ));
        });
      }
      const dateColumn = query.dateField === 'orderDate' ? 'order_date' : 'created_at';
      if (query.from !== undefined) void builder.where(dateColumn, '>=', query.from);
      if (query.to !== undefined) void builder.where(dateColumn, '<=', query.to);
      if (query.projectCode !== undefined) void builder.where('project_code', query.projectCode);
      if (query.handlerUserId !== undefined) void builder.where('handler_user_id', query.handlerUserId);
      if (query.deliveryFrom !== undefined) void builder.where('latest_delivery_date', '>=', query.deliveryFrom);
      if (query.deliveryTo !== undefined) void builder.where('latest_delivery_date', '<=', query.deliveryTo);
      // R-022 复刻补齐第 4 条：下列筛选只给销售订单；采购侧不传、行为不变。
      if (kind === 'sales') {
        const line = config.lineTable;
        const header = config.headerTable;
        if (query.itemId !== undefined) {
          void builder.whereIn(
            'id',
            knex(line).select('order_id').where('item_id', query.itemId),
          );
        }
        if (query.receiptStatus === 'done') {
          void builder.whereRaw(
            `not exists (select 1 from ${line} l where l.order_id = ${header}.id and l.shipped_qty < l.qty)`,
          );
        } else if (query.receiptStatus === 'partial') {
          void builder.whereRaw(
            `exists (select 1 from ${line} l where l.order_id = ${header}.id and l.shipped_qty > 0) and exists (select 1 from ${line} l where l.order_id = ${header}.id and l.shipped_qty < l.qty)`,
          );
        } else if (query.receiptStatus === 'none') {
          void builder.whereRaw(
            `not exists (select 1 from ${line} l where l.order_id = ${header}.id and l.shipped_qty > 0)`,
          );
        }
        if (query.invoiceStatus === 'done') {
          void builder.whereRaw(
            'invoiced_amount > 0 and payable_total is not null and payable_total > 0 and invoiced_amount >= payable_total',
          );
        } else if (query.invoiceStatus === 'partial') {
          void builder.whereRaw(
            'invoiced_amount > 0 and (payable_total is null or payable_total <= 0 or invoiced_amount < payable_total)',
          );
        } else if (query.invoiceStatus === 'none') {
          void builder.whereRaw('coalesce(invoiced_amount, 0) <= 0');
        }
        if (query.settlementCode !== undefined) void builder.where('settlement_code', query.settlementCode);
        if (query.currencyCode !== undefined) void builder.where('currency_code', query.currencyCode);
        if (query.salesPartyCode !== undefined) {
          void builder.where('sales_party_code', query.salesPartyCode);
        }
      }
    });
  }

  public async list(
    kind: OrderKind,
    query: OrderListQuery,
    withPrice = false,
  ): Promise<Page<OrderSummary>> {
    const config = CONFIG[kind];
    const knex = await this.knex();
    const base = this.listBase(knex, kind, query);
    const total = await countOf(base);
    const rows = (await this.applyListOrder(base.clone(), kind, query)
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize)) as HeaderRow[];
    // R-022 复刻补齐第 4 条返工：列表行不回 handler（只在详情回），这里也不再查人员名。
    const summaries = await itemSummariesOf(knex, config.lineTable, rows.map((row) => row.id));
    const receipt = kind === 'sales'
      ? await receiptStatusesOf(knex, config.lineTable, rows.map((row) => row.id))
      : new Map<string, ReceiptStatus>();
    const customers = kind === 'sales'
      ? await customerSummariesOf(knex, rows.map((row) => row.customer_id))
      : new Map<string, { id: string; code: string; name: string }>();
    // RS-SAL-004：列表行也回销售方名称；码缺失时回码本身。
    const salesParties = kind === 'sales'
      ? await salesPartiesOf(knex, rows.map((row) => row.sales_party_code))
      : new Map<string, { code: string; name: string }>();
    return {
      items: rows.map((row) => {
        const view = headerView(kind, row, withPrice);
        const itemSummary = summaries.get(row.id) ?? [];
        if (kind === 'purchase') return { ...view, itemSummary };
        const invoiced = num(row.invoiced_amount ?? 0);
        const payable = row.payable_total === null || row.payable_total === undefined
          ? null
          : num(row.payable_total);
        return {
          ...view,
          customer: row.customer_id === null
            ? null
            : customers.get(row.customer_id) ?? null,
          salesParty: salesPartyView(row.sales_party_code, salesParties),
          receiptStatus: receipt.get(row.id) ?? 'none',
          invoiceStatus: invoiceStatusOf(invoiced, payable),
          itemSummary,
        };
      }),
      total,
    };
  }

  public async summary(
    kind: OrderKind,
    query: OrderListQuery,
    withPrice = false,
  ): Promise<OrderListSummary> {
    const knex = await this.knex();
    const base = this.listBase(knex, kind, query);
    const count = await countOf(base);
    // 没有 viewPrice 时不回任何金额，只回条数；合计行也据此不画。
    if (!withPrice) return { count };
    const rows = (await base.clone().select('payable_total')) as unknown as {
      payable_total: string | number | null;
    }[];
    // 与列表同一顺序取页：排序后「本页合计」算的必须是屏幕上这一页。
    const pageRows = (await this.applyListOrder(
      base.clone().select('payable_total'), kind, query,
    )
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize)) as unknown as {
        payable_total: string | number | null;
      }[];
    const sumOf = (list: readonly { payable_total: string | number | null }[]): number =>
      list.reduce((sum, row) => sum + (row.payable_total === null ? 0 : num(row.payable_total)), 0);
    return { pageTotal: sumOf(pageRows), allTotal: sumOf(rows), count };
  }

  public async detail(
    kind: OrderKind,
    id: string,
    withPrice = false,
  ): Promise<OrderRecord | undefined> {
    const knex = await this.knex();
    return await readDetail(knex, kind, id, withPrice, this.docFiles);
  }

  /** 待收货/待发货清单：只选窄形状需要的列，不碰价格与备注。 */
  public async receivable(
    kind: OrderKind,
    query: OrderListQuery,
  ): Promise<Page<NarrowOrder>> {
    const config = CONFIG[kind];
    const knex = await this.knex();
    const base = knex<HeaderRow>(config.headerTable).modify((builder) => {
      void builder.whereIn('status', [...config.issuable]);
      if (query.partnerId !== undefined) void builder.where(config.headerPartner, query.partnerId);
      // R-071 条目 5：单号单独按包含匹配；状态与可收/可发集合取交集（不在集合里的状态回空）。
      if (query.orderNo !== undefined && query.orderNo !== '') {
        void builder.whereILike('order_no', `%${query.orderNo}%`);
      }
      if (query.status !== undefined) void builder.where('status', query.status);
      if (query.q !== undefined && query.q !== '') {
        const term = query.q;
        void builder.where((inner) => {
          inner.whereILike('order_no', `%${term}%`).orWhereExists(partnerNameSubquery(
            knex,
            kind === 'purchase' ? 'suppliers' : 'customers',
            `${config.headerTable}.${config.headerPartner}`,
            term,
          ));
        });
      }
    });
    const all = (await base.clone().orderBy('created_at', 'desc').orderBy('id', 'asc')) as HeaderRow[];
    const items: NarrowOrder[] = [];
    for (const row of all) {
      const lines = await knex<LineRow>(config.lineTable)
        .where({ order_id: row.id }).orderBy('id', 'asc');
      const issued = await issuedByItem(knex, kind, row.id);
      const remainingOf = new Map(
        lines.map((line) => [line.id, remainingOfLine(kind, line, issued)]),
      );
      const open = lines.filter((line) => (remainingOf.get(line.id) ?? 0) > 0);
      if (open.length === 0) continue;
      const partnerId = kind === 'purchase' ? row.supplier_id : row.customer_id;
      const partner = partnerId === null
        ? undefined
        : await partnerRef(knex, kind === 'purchase' ? 'suppliers' : 'customers', partnerId);
      const itemIds = [...new Set(open.map((line) => line.item_id))];
      // 概要与行上物料同源；按编码升序取（与条目 4 列表概要同一口径），同单去重由 itemIds 的 Set 保证。
      const itemRows = (await knex('items')
        .select('id', 'code', 'name', 'spec', 'unit_code')
        .whereIn('id', itemIds)
        .orderBy('code', 'asc')) as readonly NarrowItemRow[];
      const byItem = new Map(itemRows.map((item) => [item.id, {
        id: item.id, code: item.code, name: item.name,
        spec: item.spec, unitCode: item.unit_code,
      }]));
      // R-071 条目 5：物料编码 / 名称 / 规格按包含匹配，且只看仍有剩余的行；
      // 命中任何一条未收完的行，这张单才进结果。行本身仍返回全部剩余行。
      const matches = (term: string | undefined, value: string | null | undefined): boolean =>
        term === undefined || term === '' ||
        (value ?? '').toLowerCase().includes(term.toLowerCase());
      const itemMatches = (item: NarrowOrderLine['item']): boolean =>
        matches(query.itemCode, item.code) &&
        matches(query.itemName, item.name) &&
        matches(query.spec, item.spec);
      const hasItemFilter = [query.itemCode, query.itemName, query.spec]
        .some((term) => term !== undefined && term !== '');
      if (hasItemFilter && !open.some((line) => {
        const item = byItem.get(line.item_id);
        return item !== undefined && itemMatches(item);
      })) continue;
      const itemSummary: OrderItemSummary[] = itemRows
        .filter((item) => open.some((line) => line.item_id === item.id))
        .map((item) => ({
          code: item.code, name: item.name, spec: item.spec, unitCode: item.unit_code,
        }));
      const narrowLines: NarrowOrderLine[] = open
        .filter((line) => byItem.has(line.item_id))
        .map((line) => ({
          id: line.id,
          orderId: line.order_id,
          itemId: line.item_id,
          qty: num(line.qty),
          ...(kind === 'purchase'
            ? { receivedQty: num(line.received_qty) }
            : { shippedQty: num(line.shipped_qty) }),
          remainingQty: remainingOf.get(line.id) ?? 0,
          deliveryDate: nullIfDay(line.delivery_date ?? null),
          item: byItem.get(line.item_id)!,
        }));
      const summary: NarrowOrder = {
        id: row.id,
        orderNo: row.order_no,
        orderDate: dayString(row.order_date),
        status: row.status,
        warehouseId: row.warehouse_id ?? null,
        latestDeliveryDate: nullIfDay(row.latest_delivery_date),
        contactName: row.contact_name ?? null,
        contactPhone: row.contact_phone ?? null,
        ...(kind === 'purchase'
          ? { supplier: partner ? {
            id: partner.id, code: partner.code, name: partner.name,
            contactName: partner.contactName ?? null,
            phone: partner.phone ?? null,
          } : null }
          : { customer: partner ? {
            id: partner.id, code: partner.code, name: partner.name,
            contactName: partner.contactName ?? null,
            phone: partner.phone ?? null,
          } : null }),
        itemSummary,
        lines: narrowLines,
      };
      items.push(summary);
    }
    const start = (query.page - 1) * query.pageSize;
    return { items: items.slice(start, start + query.pageSize), total: items.length };
  }

  /**
   * R-021 条目 8：采购从销售订单选料。只回单号、日期、物品与数量；
   * 不回客户、联系人、价格、金额、备注与经办人。
   */
  public async purchaseOptions(
    query: PurchaseOptionsQuery,
  ): Promise<Page<PurchaseOption>> {
    const knex = await this.knex();
    const config = CONFIG.sales;
    const base = knex<HeaderRow>(config.headerTable).modify((builder) => {
      void builder.whereIn('status', [...config.issuable]);
      if (query.orderNo !== undefined && query.orderNo !== '') {
        void builder.whereILike('order_no', `%${query.orderNo}%`);
      }
      if (query.from !== undefined) void builder.where('order_date', '>=', query.from);
      if (query.to !== undefined) void builder.where('order_date', '<=', query.to);
    });
    const rows = (await base
      .clone()
      .orderBy('created_at', 'desc')
      .orderBy('id', 'asc')) as HeaderRow[];
    if (rows.length === 0) return { items: [], total: 0 };
    interface OptionLineRow {
      id: string; order_id: string; item_id: string; qty: string | number;
    }
    const lines = await knex<OptionLineRow>(config.lineTable)
      .select('id', 'order_id', 'item_id', 'qty')
      .whereIn('order_id', rows.map((row) => row.id))
      .orderBy('id', 'asc');
    const itemIds = [...new Set(lines.map((line) => line.item_id))];
    const itemRows = itemIds.length === 0
      ? []
      : await knex<NarrowItemRow>('items')
        .select('id', 'code', 'name', 'spec', 'unit_code')
        .whereIn('id', itemIds)
        .orderBy('code', 'asc');
    const itemOf = new Map(itemRows.map((item) => [item.id, item]));
    const linesOf = new Map<string, OptionLineRow[]>();
    for (const line of lines) {
      const list = linesOf.get(line.order_id) ?? [];
      list.push(line);
      linesOf.set(line.order_id, list);
    }
    const options: PurchaseOption[] = [];
    for (const row of rows) {
      const own = linesOf.get(row.id) ?? [];
      if (own.length === 0) continue;
      const optionLines: PurchaseOptionLine[] = own.flatMap((line) => {
        const item = itemOf.get(line.item_id);
        if (item === undefined) return [];
        return [{
          itemId: item.id,
          itemCode: item.code,
          itemName: item.name,
          spec: item.spec,
          unitCode: item.unit_code,
          qty: num(line.qty),
        }];
      });
      if (optionLines.length === 0) continue;
      const ids = new Set(optionLines.map((line) => line.itemId));
      const itemSummary: OrderItemSummary[] = itemRows
        .filter((item) => ids.has(item.id))
        .map((item) => ({
          code: item.code, name: item.name, spec: item.spec, unitCode: item.unit_code,
        }));
      options.push({
        id: row.id,
        orderNo: row.order_no,
        orderDate: dayString(row.order_date),
        itemSummary,
        lines: optionLines,
      });
    }
    const start = (query.page - 1) * query.pageSize;
    return { items: options.slice(start, start + query.pageSize), total: options.length };
  }
}

/** 读写两侧共用：读详情（含明细、往来单位摘要与剩余数量），可用事务连接。 */
async function readDetail(
  knex: Knex,
  kind: OrderKind,
  id: string,
  withPrice: boolean,
  docFiles: DocFiles,
): Promise<OrderRecord | undefined> {
  const config = CONFIG[kind];
  const row = await knex<HeaderRow>(config.headerTable).where({ id }).first();
  if (row === undefined) return undefined;
  // D-077：回链要显示请购单的单据号，不是内部编号；只在有来源时多查这一列。
  let purchaseRequestDocNo: string | null = null;
  if (kind === 'purchase' && row.purchase_request_id !== null && row.purchase_request_id !== undefined) {
    const request = await knex<{ id: string; doc_no: string }>('purchase_requests')
      .select('doc_no').where({ id: row.purchase_request_id }).first();
    purchaseRequestDocNo = request?.doc_no ?? null;
  }
  // RS-PUR-023：上游销售订单的回链显示单号，不是内部编号；只在绑定时多查这一列。
  let upstreamSalesOrderNo: string | null = null;
  if (kind === 'purchase' && row.upstream_sales_order_id !== null && row.upstream_sales_order_id !== undefined) {
    const upstream = await knex<{ id: string; order_no: string }>('sales_orders')
      .select('order_no').where({ id: row.upstream_sales_order_id }).first();
    upstreamSalesOrderNo = upstream?.order_no ?? null;
  }
  const partnerId = kind === 'purchase' ? row.supplier_id : row.customer_id;
  const partner = partnerId === null
    ? undefined
    : await partnerRef(knex, kind === 'purchase' ? 'suppliers' : 'customers', partnerId);
  const lines = await knex<LineRow>(config.lineTable)
    .where({ order_id: id })
    .orderBy('id', 'asc');
  const issued = await issuedByItem(knex, kind, id);
  const handlers = await handlersOf(knex, [row.handler_user_id, row.created_by_id]);
  const views = lines.map((line) => lineView(
    kind,
    line,
    remainingOfLine(kind, line, issued),
    withPrice,
  ));
  const summary = {
    ...headerView(kind, row, withPrice),
    // handler 只在详情回（R-022 复刻补齐第 4 条的契约）；列表投影不带这个键。
    handler: handlers.get(row.handler_user_id ?? '') ?? null,
    // 实际录入人也只在详情回：跟业务经办人分开，代录才查得出来是谁录的。
    createdBy: handlers.get(row.created_by_id ?? '') ?? null,
  };
  const salesParties = kind === 'sales'
    ? await salesPartiesOf(knex, [row.sales_party_code])
    : new Map<string, { code: string; name: string }>();
  const fileViews = await docFiles.filesOf(knex, kind === 'purchase' ? 'purchase_order' : 'sales_order', id);
  const legacyLinks = await legacyLinksOf(
    knex,
    kind === 'purchase' ? 'purchase_order' : 'sales_order',
    row.source_key,
  );
  return kind === 'purchase'
    ? {
      ...summary,
      supplierId: row.supplier_id ?? '',
      supplier: partnerView(partner),
      ...(purchaseRequestDocNo !== null ? { purchaseRequestDocNo } : {}),
      ...(upstreamSalesOrderNo !== null ? { upstreamSalesOrderNo } : {}),
      lines: views,
      files: fileViews,
      legacyLinks,
    }
    : {
      ...summary,
      customerId: row.customer_id ?? '',
      customer: partnerView(partner),
      salesParty: salesPartyView(row.sales_party_code, salesParties),
      lines: views,
      files: fileViews,
      legacyLinks,
    };
}

export class DatabaseOrderMutations implements OrderMutations {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly codes: CodeService,
    private readonly stock: StockMutations,
    private readonly docFiles: DocFiles,
  ) {}

  private async knex(tx?: DatabaseConnection): Promise<Knex> {
    return await (tx ?? this.database.connection()).client<Knex>();
  }

  private async inTransaction<T>(
    transaction: DatabaseConnection | undefined,
    work: (tx: DatabaseConnection) => Promise<T>,
  ): Promise<T> {
    if (transaction !== undefined) return await work(transaction);
    return await this.database.transaction(work);
  }

  private async requirePartner(
    knex: Knex,
    kind: OrderKind,
    partnerId: string,
  ): Promise<void> {
    const config = CONFIG[kind];
    const side = kind === 'purchase' ? 'suppliers' : 'customers';
    // 客户没有状态列；只有供应商的准入状态会挡单。
    const row = await knex(side)
      .select(side === 'suppliers' ? ['id', 'status'] : ['id'])
      .where({ id: partnerId })
      .first<{ id: string; status?: string } | undefined>();
    if (row === undefined) {
      // 拆表后「存在但不是这一侧」要照旧报 partner-not-supplier / partner-not-customer。
      const other = kind === 'purchase' ? 'customers' : 'suppliers';
      const exists = await knex<{ id: string }>(other).select('id').where({ id: partnerId }).first();
      if (exists !== undefined) return fail(config.wrongPartner, partnerId);
      return fail('partner-not-found', partnerId);
    }
    if (row.status !== undefined && row.status !== 'active') return fail('partner-inactive', partnerId);
  }

  /** RS-PUR-023：上游只能是销售订单；空值表示不绑定，给值时必须存在且未取消。 */
  private async requireUpstreamSalesOrder(
    knex: Knex,
    upstreamSalesOrderId: string | null | undefined,
  ): Promise<void> {
    if (upstreamSalesOrderId === undefined || upstreamSalesOrderId === null) return;
    const row = await knex<{ id: string; status: string }>('sales_orders')
      .select('status').where({ id: upstreamSalesOrderId }).first();
    if (row === undefined || row.status === 'cancelled') {
      fail('upstream-order-invalid', upstreamSalesOrderId);
    }
  }

  private async requireHeader(
    knex: Knex,
    kind: OrderKind,
    id: string,
  ): Promise<HeaderRow> {
    const row = await knex<HeaderRow>(CONFIG[kind].headerTable)
      .where({ id })
      .forUpdate()
      .first();
    if (row === undefined) return fail('order-not-found', id);
    return row;
  }

  private async insertLines(
    knex: Knex,
    kind: OrderKind,
    orderId: string,
    lines: readonly LineInput[],
    amounts: readonly AmountLineResult[],
  ): Promise<void> {
    const config = CONFIG[kind];
    for (const [index, line] of lines.entries()) {
      const amount = amounts[index];
      await knex(config.lineTable).insert({
        id: randomUUID(),
        order_id: orderId,
        item_id: line.itemId.trim(),
        qty: line.qty,
        price: amount.price,
        delivery_date: line.deliveryDate ?? null,
        tax_rate: amount.taxRate,
        tax_excluded_price: amount.taxExcludedPrice,
        tax_excluded_amount: amount.taxExcludedAmount,
        tax_amount: amount.taxAmount,
        tax_included_amount: amount.taxIncludedAmount,
        note: line.note ?? null,
        unit_relation: line.unitRelation ?? null,
        base_qty: line.baseQty ?? null,
        aux_unit: line.auxUnit ?? null,
      });
    }
  }

  private async detailIn(
    knex: Knex,
    kind: OrderKind,
    id: string,
  ): Promise<OrderRecord> {
    const record = await readDetail(knex, kind, id, true, this.docFiles);
    if (record === undefined) return fail('order-not-found', id);
    return record;
  }

  public async create(
    kind: OrderKind,
    input: CreateOrderInput,
    byUserId: string,
    transaction?: DatabaseConnection,
    requestId?: string,
    reason?: string,
  ): Promise<OrderRecord> {
    validateLines(input.lines);
    return await this.inTransaction(transaction, async (tx) => {
      const knex = await this.knex(tx);
      await this.requirePartner(knex, kind, input.partnerId);
      if (kind === 'purchase') await this.requireUpstreamSalesOrder(knex, input.upstreamSalesOrderId);
      await assertItemsActive(knex, input.lines.map((line) => line.itemId));
      if (input.warehouseId !== undefined && input.warehouseId !== null) {
        const warehouse = await knex<{ id: string; status: string }>('warehouses')
          .select('status').where({ id: input.warehouseId }).first();
        if (warehouse === undefined) fail('warehouse-not-found', input.warehouseId);
        if (warehouse.status !== 'active') fail('warehouse-inactive', input.warehouseId);
      }
      await assertOrderDicts(tx, input.settlementCode, input.projectCode);
      if (kind === 'sales') await assertSalesPartyCode(tx, input.salesPartyCode);
      let handlerUserId: string | null = null;
      if (input.handlerUserId !== undefined && input.handlerUserId !== null) {
        await requireActivePerson(knex, input.handlerUserId);
        handlerUserId = input.handlerUserId;
      } else if (input.handlerUserId === undefined && await isActivePerson(knex, byUserId)) {
        handlerUserId = byUserId;
      }
      const actor = await operationActor(knex, byUserId);
      const handler = handlerUserId === null
        ? undefined
        : (await handlersOf(knex, [handlerUserId])).get(handlerUserId);
      // 经办人不是登录人就是代录：业务归属照收，但实际操作人必须单独留痕。
      const proxyChanges: ChangeEntry[] = handler !== undefined && handler.userId !== byUserId
        ? [proxyEntry(actor, handler, 'proxy-entry')]
        : [];
      const amounts = computedAmounts(input.lines);
      const totals = headerTotals(amounts, input.discountAmount ?? 0);
      const config = CONFIG[kind];
      const orderNo = await this.codes.nextCode(tx, config.prefix);
      const id = randomUUID();
      const now = new Date();
      try {
        await knex(config.headerTable).insert({
          id,
          order_no: orderNo,
          [config.headerPartner]: input.partnerId,
          order_date: input.orderDate,
          status: 'draft',
          remark: input.remark ?? '',
          created_by_id: byUserId,
          warehouse_id: input.warehouseId ?? null,
          contact_name: input.contactName ?? null,
          contact_phone: input.contactPhone ?? null,
          delivery_address: input.deliveryAddress ?? null,
          settlement_code: input.settlementCode ?? null,
          project_code: input.projectCode ?? null,
          ...(config.headerPartner === 'customer_id'
            ? {
              customer_order_no: input.customerOrderNo ?? null,
              quotation_id: input.quotationId ?? null,
              // R-022 复刻补齐第 4 条：新建时服务端填 CNY；老单据不回填。
              currency_code: 'CNY',
              // RS-SAL-004：销售方只存码；空着表示未填。
              sales_party_code: (input.salesPartyCode ?? '').trim() || null,
            }
            : {}),
          ...(kind === 'purchase'
            ? {
              purchase_request_id: input.purchaseRequestId ?? null,
              upstream_sales_order_id: input.upstreamSalesOrderId ?? null,
            }
            : {}),
          handler_user_id: handlerUserId,
          discount_amount: totals.discountAmount,
          total_qty: totals.totalQty,
          tax_included_total: totals.taxIncludedTotal,
          tax_excluded_total: totals.taxExcludedTotal,
          tax_total: totals.taxTotal,
          payable_total: totals.payableTotal,
          latest_delivery_date: latestOf(input.lines),
          created_at: now,
          updated_at: now,
        });
      } catch (error) {
        // R-068 冻结日：业务表里已有同号的迁入旧单时唯一索引会拒绝；照库存单回 409，
        // 不再漏成 500。事务回滚，发号器的自增也一并撤销。
        if (isUniqueConstraintViolation(error)) {
          fail(kind === 'purchase' ? 'purchase-order-no-taken' : 'sales-order-no-taken', orderNo);
        }
        throw error;
      }
      await this.insertLines(knex, kind, id, input.lines, amounts);
      // 同事务追加操作记录；故意放在附件绑定之前，附件失败时这一行一起回滚。
      const changed: ChangeEntry[] = [
        { field: 'orderDate', after: input.orderDate },
        ...(input.remark === undefined ? [] : [{ field: 'remark', after: input.remark }]),
        { field: kind === 'purchase' ? 'supplierId' : 'customerId', after: input.partnerId },
        ...(input.warehouseId === undefined ? [] : [{ field: 'warehouseId', after: input.warehouseId }]),
        ...(input.projectCode === undefined ? [] : [{ field: 'projectCode', after: input.projectCode }]),
        ...(input.settlementCode === undefined ? [] : [{ field: 'settlementCode', after: input.settlementCode }]),
        ...(input.customerOrderNo === undefined ? [] : [{ field: 'customerOrderNo', after: input.customerOrderNo }]),
        ...(kind === 'sales' && input.salesPartyCode !== undefined
          ? [{ field: 'salesPartyCode', after: input.salesPartyCode }]
          : []),
        { field: 'discountAmount', after: totals.discountAmount },
        { field: 'lineCount', after: input.lines.length },
        ...proxyChanges,
        // 完整联系方式进摘要也只记「改过」，值不入库。
        ...(input.contactPhone === undefined ? [] : [{ field: 'contactPhone', after: input.contactPhone }]),
        ...(input.deliveryAddress === undefined ? [] : [{ field: 'deliveryAddress', after: input.deliveryAddress }]),
      ];
      await recordOperation(knex, actor, {
        docType: kind === 'purchase' ? 'purchaseOrders' : 'salesOrders',
        docId: id,
        docNo: orderNo,
        action: 'create',
        ...(reason === undefined ? {} : { reason }),
        changeSummary: { changed },
        requestId: requestId ?? randomUUID(),
        whitelist: [
          ...HEAD_WHITELIST,
          kind === 'purchase' ? 'supplierId' : 'customerId',
          'lineCount',
          HANDLER_PROXY_FIELD,
        ],
        sensitiveFields: SENSITIVE_FIELDS,
      });
      await this.docFiles.bind(
        knex, kind === 'purchase' ? 'purchase_order' : 'sales_order', id, input.fileIds, byUserId,
      );
      return await this.detailIn(knex, kind, id);
    });
  }

  public async update(
    kind: OrderKind,
    id: string,
    input: UpdateOrderInput,
    byUserId: string,
    requestId?: string,
  ): Promise<OrderRecord> {
    return await this.inTransaction(undefined, async (tx) => {
      const knex = await this.knex(tx);
      const header = await this.requireHeader(knex, kind, id);
      if (header.status !== 'draft') return fail('not-draft');
      if (
        input.partnerId === undefined &&
        input.orderDate === undefined &&
        input.remark === undefined &&
        input.lines === undefined &&
        input.warehouseId === undefined &&
        input.contactName === undefined &&
        input.contactPhone === undefined &&
        input.deliveryAddress === undefined &&
        input.settlementCode === undefined &&
        input.projectCode === undefined &&
        input.customerOrderNo === undefined &&
        input.handlerUserId === undefined &&
        input.discountAmount === undefined &&
        input.salesPartyCode === undefined &&
        input.upstreamSalesOrderId === undefined &&
        input.fileIds === undefined
      ) {
        return fail('empty-update');
      }
      if (input.partnerId !== undefined) {
        await this.requirePartner(knex, kind, input.partnerId);
      }
      if (kind === 'purchase' && input.upstreamSalesOrderId !== undefined) {
        await this.requireUpstreamSalesOrder(knex, input.upstreamSalesOrderId);
      }
      if (input.warehouseId !== undefined && input.warehouseId !== null) {
        const warehouse = await knex<{ id: string; status: string }>('warehouses')
          .select('status').where({ id: input.warehouseId }).first();
        if (warehouse === undefined) fail('warehouse-not-found', input.warehouseId);
        if (warehouse.status !== 'active') fail('warehouse-inactive', input.warehouseId);
      }
      await assertOrderDicts(tx, input.settlementCode, input.projectCode);
      if (kind === 'sales') await assertSalesPartyCode(tx, input.salesPartyCode);
      if (input.handlerUserId !== undefined && input.handlerUserId !== null) {
        await requireActivePerson(knex, input.handlerUserId);
      }
      const actor = await operationActor(knex, byUserId);
      const proxyChanges: ChangeEntry[] = [];
      if (input.handlerUserId !== undefined && input.handlerUserId !== header.handler_user_id) {
        const refs = await handlersOf(knex, [header.handler_user_id, input.handlerUserId]);
        const before = header.handler_user_id === null
          ? null
          : refs.get(header.handler_user_id) ?? null;
        const after = input.handlerUserId === null
          ? null
          : refs.get(input.handlerUserId) ?? null;
        // 只要经办人真的变了就记一条：旧经办人、新经办人和实际执行人一起留在同一条里。
        // 新经办人是操作人本人时也记 —— 否则「谁把单子改回自己」会没有痕迹。
        proxyChanges.push(proxyEntry(actor, after, 'handler-change', before));
      }
      let amounts: readonly AmountLineResult[] | undefined;
      if (input.lines !== undefined) {
        validateLines(input.lines);
        await assertItemsActive(knex, input.lines.map((line) => line.itemId));
        amounts = computedAmounts(input.lines);
      }
      const config = CONFIG[kind];
      const patch: Record<string, unknown> = {
        ...(input.partnerId === undefined ? {} : { [config.headerPartner]: input.partnerId }),
        ...(input.orderDate === undefined ? {} : { order_date: input.orderDate }),
        ...(input.remark === undefined ? {} : { remark: input.remark }),
        ...(input.warehouseId === undefined ? {} : { warehouse_id: input.warehouseId }),
        ...(input.contactName === undefined ? {} : { contact_name: input.contactName }),
        ...(input.contactPhone === undefined ? {} : { contact_phone: input.contactPhone }),
        ...(input.deliveryAddress === undefined ? {} : { delivery_address: input.deliveryAddress }),
        ...(input.settlementCode === undefined ? {} : { settlement_code: input.settlementCode }),
        ...(input.projectCode === undefined ? {} : { project_code: input.projectCode }),
        ...(input.customerOrderNo === undefined ? {} : { customer_order_no: input.customerOrderNo }),
        ...(kind === 'sales' && input.salesPartyCode !== undefined
          ? { sales_party_code: (input.salesPartyCode ?? '').trim() || null }
          : {}),
        ...(kind === 'purchase' && input.upstreamSalesOrderId !== undefined
          ? { upstream_sales_order_id: input.upstreamSalesOrderId }
          : {}),
        ...(input.handlerUserId === undefined ? {} : { handler_user_id: input.handlerUserId }),
        updated_at: new Date(),
      };
      if (input.lines !== undefined) {
        await knex(config.lineTable).where({ order_id: id }).delete();
        await this.insertLines(knex, kind, id, input.lines, amounts ?? []);
      }
      // 头上合计每次都按最终行重算：改优惠、改行都能保持不变量。
      const finalLines = await this.linesAsInputs(knex, kind, id);
      const totals = headerTotals(
        computedAmounts(finalLines),
        input.discountAmount ?? num(header.discount_amount ?? 0),
      );
      await knex(config.headerTable).where({ id }).update({
        ...patch,
        discount_amount: totals.discountAmount,
        total_qty: totals.totalQty,
        tax_included_total: totals.taxIncludedTotal,
        tax_excluded_total: totals.taxExcludedTotal,
        tax_total: totals.taxTotal,
        payable_total: totals.payableTotal,
        latest_delivery_date: latestOf(finalLines),
      });
      const beforePartner = kind === 'purchase' ? header.supplier_id : header.customer_id;
      const changed: ChangeEntry[] = [
        ...(input.orderDate === undefined ? [] : [{ field: 'orderDate', before: dayString(header.order_date), after: input.orderDate }]),
        ...(input.remark === undefined ? [] : [{ field: 'remark', before: header.remark, after: input.remark }]),
        ...(input.partnerId === undefined ? [] : [{ field: kind === 'purchase' ? 'supplierId' : 'customerId', before: beforePartner, after: input.partnerId }]),
        ...(input.warehouseId === undefined ? [] : [{ field: 'warehouseId', before: header.warehouse_id, after: input.warehouseId }]),
        ...(input.projectCode === undefined ? [] : [{ field: 'projectCode', before: header.project_code, after: input.projectCode }]),
        ...(input.settlementCode === undefined ? [] : [{ field: 'settlementCode', before: header.settlement_code, after: input.settlementCode }]),
        ...(input.customerOrderNo === undefined ? [] : [{ field: 'customerOrderNo', before: header.customer_order_no ?? null, after: input.customerOrderNo }]),
        ...(kind === 'sales' && input.salesPartyCode !== undefined
          ? [{ field: 'salesPartyCode', before: header.sales_party_code ?? null, after: input.salesPartyCode }]
          : []),
        ...(kind === 'purchase' && input.upstreamSalesOrderId !== undefined
          ? [{ field: 'upstreamSalesOrderId', before: header.upstream_sales_order_id ?? null, after: input.upstreamSalesOrderId }]
          : []),
        ...(input.contactPhone === undefined ? [] : [{ field: 'contactPhone', before: header.contact_phone, after: input.contactPhone }]),
        ...proxyChanges,
      ];
      await recordOperation(knex, actor, {
        docType: kind === 'purchase' ? 'purchaseOrders' : 'salesOrders',
        docId: id,
        docNo: header.order_no,
        action: 'update',
        changeSummary: { changed },
        requestId: requestId ?? randomUUID(),
        whitelist: [
          ...HEAD_WHITELIST,
          ...(kind === 'purchase' ? ['supplierId', 'upstreamSalesOrderId'] : ['customerId']),
          HANDLER_PROXY_FIELD,
        ],
        sensitiveFields: SENSITIVE_FIELDS,
      });
      await this.docFiles.bind(
        knex, kind === 'purchase' ? 'purchase_order' : 'sales_order', id, input.fileIds, byUserId,
      );
      return await this.detailIn(knex, kind, id);
    });
  }

  /** RS-PUR-023：记录「已打印」，不是真的打印。只对采购订单开放，重复置位幂等。 */
  public async markPrinted(
    kind: OrderKind,
    id: string,
    byUserId: string,
    requestId: string,
  ): Promise<OrderRecord> {
    if (kind !== 'purchase') fail('not-issuable', 'markPrinted 只支持采购订单');
    return await this.inTransaction(undefined, async (tx) => {
      const knex = await this.knex(tx);
      const header = await this.requireHeader(knex, kind, id);
      if (header.print_status !== 'printed') {
        await knex('purchase_orders').where({ id }).update({
          print_status: 'printed', updated_at: new Date(),
        });
        await recordOperation(knex, await operationActor(knex, byUserId), {
          docType: 'purchaseOrders',
          docId: id,
          docNo: header.order_no,
          action: 'update',
          changeSummary: {
            changed: [{ field: 'printStatus', before: header.print_status, after: 'printed' }],
          },
          requestId,
          whitelist: PRINT_WHITELIST,
          sensitiveFields: SENSITIVE_FIELDS,
        });
      }
      return await this.detailIn(knex, kind, id);
    });
  }

  /**
   * R-022 第三批 RS-SAL-016：复制销售订单成一张新草稿。
   * 表头只带客户、仓库、联系人、交货地址、结算方式、项目、销售方、经办人与优惠金额；
   * 明细连单价一起复制，由 create 重新发号、重算金额并写这条新单自己的操作记录。
   * 备注、来源键、附件、下游数量与已收 / 已开票金额都不带过来，原单一个字节不改。
   */
  public async copy(
    kind: OrderKind,
    id: string,
    input: CopyOrderInput,
    byUserId: string,
    requestId: string,
  ): Promise<OrderRecord> {
    if (kind !== 'sales') fail('not-copyable', '只支持销售订单复制');
    return await this.inTransaction(undefined, async (tx) => {
      const knex = await this.knex(tx);
      const header = await knex<HeaderRow>(CONFIG[kind].headerTable)
        .where({ id }).forUpdate().first();
      if (header === undefined) fail('sales-order-not-found', id);
      if (header.status === 'cancelled') fail('not-copyable', id);
      const lines = await this.linesAsInputs(knex, kind, id);
      return await this.create(kind, {
        partnerId: header.customer_id ?? '',
        orderDate: input.orderDate ?? dayString(header.order_date),
        remark: '',
        warehouseId: header.warehouse_id,
        contactName: header.contact_name,
        contactPhone: header.contact_phone,
        deliveryAddress: header.delivery_address,
        settlementCode: header.settlement_code,
        projectCode: header.project_code,
        handlerUserId: header.handler_user_id,
        discountAmount: num(header.discount_amount ?? 0),
        ...(kind === 'sales' ? { salesPartyCode: header.sales_party_code ?? null } : {}),
        lines,
      }, byUserId, tx, requestId);
    });
  }

  /** 从库里的最终行还原金额输入；存的是已算好的列，重算结果与原值一致。 */
  private async linesAsInputs(
    knex: Knex,
    kind: OrderKind,
    orderId: string,
  ): Promise<readonly LineInput[]> {
    const rows = await knex<LineRow>(CONFIG[kind].lineTable)
      .where({ order_id: orderId })
      .orderBy('id', 'asc');
    return rows.map((row) => ({
      itemId: row.item_id,
      qty: num(row.qty),
      price: row.price === null || row.price === undefined ? null : num(row.price),
      taxExcludedPrice: row.tax_excluded_price === null || row.tax_excluded_price === undefined ? null : num(row.tax_excluded_price),
      taxRate: row.tax_rate === null || row.tax_rate === undefined ? null : num(row.tax_rate),
      deliveryDate: row.delivery_date === null || row.delivery_date === undefined ? null : dayString(row.delivery_date),
      note: row.note,
      unitRelation: row.unit_relation ?? null,
      baseQty: row.base_qty === null || row.base_qty === undefined ? null : num(row.base_qty),
      auxUnit: row.aux_unit ?? null,
    }));
  }

  public async submit(kind: OrderKind, id: string, byUserId: string, requestId: string): Promise<OrderRecord> {
    return await this.inTransaction(undefined, async (tx) => {
      const knex = await this.knex(tx);
      const header = await this.requireHeader(knex, kind, id);
      if (header.status !== 'draft') return fail('not-draft');
      const at = new Date();
      await knex(CONFIG[kind].headerTable).where({ id }).update({
        status: 'ordered',
        submitted_at: at,
        updated_at: at,
      });
      await recordOperation(knex, await operationActor(knex, byUserId), {
        docType: kind === 'purchase' ? 'purchaseOrders' : 'salesOrders',
        docId: id,
        docNo: header.order_no,
        action: 'submit',
        changeSummary: {
          changed: [
            { field: 'status', before: header.status, after: 'ordered' },
            { field: 'submittedAt', after: at.toISOString() },
          ],
        },
        requestId,
        whitelist: STATUS_WHITELIST,
        sensitiveFields: [],
      });
      return await this.detailIn(knex, kind, id);
    });
  }

  public async cancel(
    kind: OrderKind, id: string, byUserId: string, requestId: string, reason?: string,
  ): Promise<OrderRecord> {
    return await this.inTransaction(undefined, async (tx) => {
      const knex = await this.knex(tx);
      const header = await this.requireHeader(knex, kind, id);
      if (
        header.status !== 'draft' &&
        header.status !== 'ordered' &&
        header.status !== CONFIG[kind].partialStatus
      ) {
        return fail('not-cancellable');
      }
      const linked = await knex<{ id: string }>('stock_docs')
        .select('id')
        .where('source_type', CONFIG[kind].sourceType)
        .where('source_id', id)
        .first();
      if (linked !== undefined) return fail('not-cancellable');
      await knex(CONFIG[kind].headerTable).where({ id }).update({
        status: 'cancelled',
        updated_at: new Date(),
      });
      // 草稿的放弃没有业务后果，用 abandonDraft 不要求原因；已提交订单进终态用 cancel，
      // reason 由 recordOperation 强制必填，缺原因时上面的状态写入随事务一起回滚。
      const draft = header.status === 'draft';
      await recordOperation(knex, await operationActor(knex, byUserId), {
        docType: kind === 'purchase' ? 'purchaseOrders' : 'salesOrders',
        docId: id,
        docNo: header.order_no,
        action: draft ? 'abandonDraft' : 'cancel',
        ...(draft ? {} : { reason }),
        changeSummary: { changed: [{ field: 'status', before: header.status, after: 'cancelled' }] },
        requestId,
        whitelist: ['status'],
        sensitiveFields: [],
      });
      return await this.detailIn(knex, kind, id);
    });
  }

  public async issue(
    kind: OrderKind,
    id: string,
    input: IssueInput,
    byUserId: string,
    requestId: string,
  ): Promise<StockDocRecord> {
    const config = CONFIG[kind];
    return await this.inTransaction(undefined, async (tx) => {
      const knex = await this.knex(tx);
      const header = await this.requireHeader(knex, kind, id);
      if (!config.issuable.includes(header.status as OrderStatus)) {
        return fail('not-issuable');
      }
      const warehouse = await knex<{ id: string; status: string }>('warehouses')
        .select('id', 'status')
        .where({ id: input.warehouseId })
        .first();
      if (warehouse === undefined) return fail('warehouse-not-found', input.warehouseId);
      if (warehouse.status !== 'active') return fail('warehouse-inactive', input.warehouseId);

      const orderLines = await knex<LineRow>(config.lineTable)
        .where({ order_id: id })
        .orderBy('id', 'asc');
      const issued = await issuedByItem(knex, kind, id);
      const remainingOf = new Map(
        orderLines.map((line) => [
          line.id,
          remainingOfLine(kind, line, issued),
        ]),
      );
      let selected: readonly IssueLineInput[];
      const lineViolations: LineViolation[] = [];
      let lineCode: OrderRuleCode | undefined;
      let lineDetail: string | undefined;
      const markLine = (code: OrderRuleCode, row: number, detail?: string): void => {
        lineCode ??= code;
        lineDetail ??= detail;
        lineViolations.push({ line: row, field: 'qty' });
      };
      if (input.lines === undefined) {
        selected = orderLines
          .filter((line) => (remainingOf.get(line.id) ?? 0) > 0)
          .map((line) => ({ lineId: line.id, qty: remainingOf.get(line.id)! }));
      } else {
        const seen = new Set<string>();
        selected = input.lines.map((entry, index) => {
          const row = index + 1;
          if (seen.has(entry.lineId)) markLine('line-invalid', row, 'duplicate lineId');
          seen.add(entry.lineId);
          const remaining = remainingOf.get(entry.lineId);
          if (remaining === undefined) markLine('line-invalid', row, 'unknown lineId');
          else if (!Number.isFinite(entry.qty) || entry.qty <= 0) markLine('line-invalid', row, 'qty');
          else if (remaining <= 0) markLine('lines-issued', row, entry.lineId);
          else if (entry.qty > remaining) markLine('qty-exceeds', row, entry.lineId);
          return entry;
        });
      }
      if (lineViolations.length > 0) {
        fail(lineCode ?? 'line-invalid', lineDetail, lineViolations);
      }
      if (selected.length === 0) return fail('lines-issued');
      const items = selected.map((entry) =>
        orderLines.find((line) => line.id === entry.lineId)!.item_id,
      );
      await assertItemsActive(knex, items);
      const today = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(new Date());
      // 生成的草稿带头的联系信息与经办人（当前操作人，不是订单上的经办人），
      // 以及订单行上的单价与税率；单价和税率各自独立判断，税率没填也要把单价带过去。
      const stockDoc = await this.stock.createDoc(
        {
          docType: config.docType,
          reason: config.reason,
          sourceType: config.sourceType,
          sourceId: id,
          docDate: today,
          partnerId: (kind === 'purchase' ? header.supplier_id : header.customer_id) ?? null,
          contactName: header.contact_name,
          contactPhone: header.contact_phone,
          deliveryAddress: header.delivery_address,
          customerOrderNo: kind === 'sales' ? header.customer_order_no : null,
          projectCode: header.project_code,
          lines: selected.map((entry) => {
            const line = orderLines.find((row) => row.id === entry.lineId)!;
            const hasPrice = line.price !== null && line.price !== undefined;
            const hasTaxRate = line.tax_rate !== null && line.tax_rate !== undefined;
            return {
              itemId: line.item_id,
              warehouseId: input.warehouseId,
              qty: entry.qty,
              batchNo: '',
              ...(hasPrice || hasTaxRate
                ? {
                    ...(hasPrice ? { taxIncludedPrice: num(line.price) } : {}),
                    ...(hasTaxRate ? { taxRate: num(line.tax_rate) } : {}),
                    // 没税率时未税单价会触发金额算法的 line-price-invalid，不要带过去。
                    ...(hasTaxRate && line.tax_excluded_price !== null && line.tax_excluded_price !== undefined
                      ? { taxExcludedPrice: num(line.tax_excluded_price) }
                      : {}),
                  }
                : {}),
            };
          }),
        },
        byUserId,
        tx,
        {
          actor: await operationActor(knex, byUserId),
          requestId,
          generatedReason: `由订单 ${header.order_no} 生成库存单据`,
        },
      );
      await recordOperation(knex, await operationActor(knex, byUserId), {
        docType: kind === 'purchase' ? 'purchaseOrders' : 'salesOrders',
        docId: id,
        docNo: header.order_no,
        action: 'create',
        reason: `生成库存单据 ${stockDoc.docNo}`,
        changeSummary: {
          // 直接记单号：操作记录展示层不该拿这个 id 再查一次，也不该显示裸 UUID。
          changed: [{ field: 'stockDocId', after: String(stockDoc.docNo) }],
        },
        requestId,
        whitelist: ['stockDocId'],
        sensitiveFields: [],
      });
      return stockDoc;
    });
  }
}

export const orderReaderToken: ServiceToken<OrderReader> =
  createServiceToken<OrderReader>('app/order-reader');
export const orderMutationsToken: ServiceToken<OrderMutations> =
  createServiceToken<OrderMutations>('app/order-mutations');

export default class OrdersProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.orders';

  public override register(): void {
    this.app.container.singleton(orderReaderToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      return new DatabaseOrderReader(database, this.app.container.resolve(docFilesToken));
    });
    this.app.container.singleton(orderMutationsToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      const codes = this.app.container.resolve(codeServiceToken);
      const stock = this.app.container.resolve(stockMutationsToken);
      return new DatabaseOrderMutations(database, codes, stock, this.app.container.resolve(docFilesToken));
    });
  }
}
