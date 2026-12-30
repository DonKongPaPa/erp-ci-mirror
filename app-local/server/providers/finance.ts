import type { Application } from '@nocobase/app-server/application';
import { loggingToken } from '@nocobase/app-server/logging';
import { databaseManagerToken, type DatabaseConnection, type DatabaseManager } from '@nocobase/db';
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

import { assertActiveCodes, BizDictRuleError } from './biz-dict.js';
import { partnerNameSubquery } from './partner-refs.js';
import type { LineViolation } from './line-violations.js';
import { CODE_PREFIXES, codeServiceToken, type CodeService } from './codes.js';
import { docFilesToken, type DocFiles, type DocFileView } from './doc-files.js';
import { roundAmount } from './doc-amounts.js';
import { writeBackPurchaseOrders, type WriteBackLogger } from './finance-writeback.js';
import { dateOnly } from '../helpers/date-only.js';

/**
 * R-065 第一片：支出记录与到票记录的读写服务。
 *
 * 回写是重算：登记与作废都在同一个事务里锁住涉及的订单头，再按「状态 confirmed、
 * 指向这张订单的行」求和写回。加减法在并发与重试下会漂，重算是幂等的。
 */
export type FinanceKind = 'expense' | 'invoiceReceipt';
export type FinanceStatus = 'draft' | 'confirmed' | 'void';
export type BindMode = 'purchase_order' | 'none' | 'payable_recon' | 'sale_order';

export type FinanceRuleCode =
  | 'finance-not-found'
  | 'not-draft'
  | 'voided'
  | 'line-invalid'
  | 'order-not-payable'
  | 'supplier-mixed'
  | 'dict-code-invalid'
  | 'person-invalid'
  | 'partner-invalid'
  | 'recon-not-open'
  | 'settled-overpaid';

export class FinanceRuleError extends Error {
  public constructor(
    readonly code: FinanceRuleCode,
    readonly detail?: string,
    readonly violations?: readonly LineViolation[],
  ) {
    super(detail === undefined ? `Finance rule violated: ${code}` : `Finance rule violated: ${code} (${detail})`);
    this.name = 'FinanceRuleError';
  }
}

function fail(code: FinanceRuleCode, detail?: string, violations?: readonly LineViolation[]): never {
  throw new FinanceRuleError(code, detail, violations);
}

export interface FinanceLine {
  readonly id: string;
  readonly recordId: string;
  readonly purchaseOrderId: string;
  /** R-065 复刻波 2：绑应付对账单时有值，绑采购订单时恒为 null；键始终出现。 */
  readonly payableReconId: string | null;
  /** RS-FIN-004：绑销售订单时有值，其它模式恒为 null；键始终出现。 */
  readonly salesOrderId: string | null;
  readonly orderNo: string;
  readonly orderPayableAmount: number;
  readonly paidBefore: number;
  readonly invoicedBefore: number;
  readonly amount: number;
  readonly note: string | null;
  /** 旧系统导入的请款快照；未导入为 null。 */
  readonly requestAmount: number | null;
  readonly requestPaidAmount: number | null;
  readonly sourceRequestDocNo: string | null;
}

export interface PersonRef { readonly userId: string; readonly name: string; }
export interface SupplierRef {
  readonly id: string; readonly code: string; readonly name: string;
  readonly payeeAccountNo: string | null;
  readonly payeeBankName: string | null;
  readonly payeeBankCode: string | null;
}

export interface FinanceRecord {
  readonly id: string;
  readonly docNo: string;
  readonly date: string;
  readonly status: FinanceStatus;
  readonly expenseTypeCode?: string | null;
  readonly expenseTypeLabel?: string | null;
  readonly fundAccountCode?: string | null;
  readonly fundAccountLabel?: string | null;
  readonly invoiceTypeCode?: string | null;
  readonly invoiceTypeLabel?: string | null;
  readonly issuerName?: string | null;
  readonly invoiceNo?: string | null;
  readonly payeeName: string | null;
  readonly supplier: SupplierRef | null;
  readonly payeeAccountNo?: string | null;
  readonly payeeBankName?: string | null;
  readonly payeeBankCode?: string | null;
  readonly bindMode: BindMode;
  readonly handler: PersonRef | null;
  readonly projectCode: string | null;
  readonly projectLabel: string | null;
  readonly remark: string;
  /** RS-FIN-001：币种只存码，null = 本币；本应用没有汇率表，不换算。 */
  readonly currencyCode?: string | null;
  readonly totalAmount: number;
  readonly confirmedAt: string | null;
  readonly voidedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  /**
   * RS-FIN-003③：支出记录上的来源请款单号；手工新建为 null，键始终出现。
   * 请款单转出的支出没有明细行，沿 R-066 的既有回链 `finance_request_docs.expense_record_id` 读。
   */
  readonly sourceRequestDocNo?: string | null;
  readonly lines: readonly FinanceLine[];
  readonly files?: readonly DocFileView[];
}

/** RS-FIN-019：采购物品入库追踪表的一行（订单行 × 物品）。无表结构变更，数量全是回写列的函数。 */
export interface DeliveryTrackingRow {
  readonly order: { readonly id: string; readonly no: string; readonly date: string };
  readonly partner: { readonly id: string; readonly code: string; readonly name: string } | null;
  readonly item: {
    readonly id: string; readonly code: string; readonly name: string;
    readonly spec: string | null; readonly unitCode: string;
    readonly barcode: string | null; readonly categoryCode: string | null;
  };
  readonly taxIncludedPrice: number | null;
  readonly qty: number;
  readonly taxIncludedAmount: number | null;
  readonly doneQty: number;
  readonly returnQty: number;
  readonly actualQty: number;
  readonly pendingQty: number;
  readonly projectCode: string | null;
  readonly deliveryDate: string | null;
  readonly deliveryStatus: 'shipped' | 'partial' | 'none';
  readonly overdue: boolean;
  readonly overdueDays: number | null;
}

export interface PayableOrder {
  readonly id: string;
  readonly orderNo: string;
  readonly orderDate: string;
  readonly status: string;
  readonly payableTotal: number | null;
  readonly paidAmount: number;
  readonly invoicedAmount: number;
  readonly unpaidAmount: number | null;
  readonly supplier: SupplierRef | null;
}

export interface FinancePageQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly status?: FinanceStatus;
  readonly supplierId?: string;
  readonly typeCode?: string;
  readonly invoiceNo?: string;
  readonly projectCode?: string;
  readonly fundAccountCode?: string;
  readonly handlerUserId?: string;
  /** 发起人 = 建单人；只作筛选，不在列表响应里回名称。 */
  readonly initiatorUserId?: string;
  readonly currencyCode?: string;
  readonly from?: string;
  readonly to?: string;
  readonly q?: string;
  /** R-021 条目 11：按行上的采购订单反查（到票 / 付款页签的取数参数）。 */
  readonly purchaseOrderId?: string;
  /** RS-SAL-022：按行上的销售订单反查（销售详情的支出页签）。 */
  readonly salesOrderId?: string;
}

export interface FinanceLineInput {
  readonly purchaseOrderId: string;
  readonly payableReconId?: string | null;
  /** RS-FIN-004：绑销售订单时的销售订单标识。 */
  readonly salesOrderId?: string | null;
  readonly amount: number;
  readonly note?: string | null;
}
export interface CreateFinanceInput {
  readonly date: string;
  readonly bindMode: BindMode;
  readonly amount?: number;
  readonly lines?: readonly FinanceLineInput[];
  readonly typeCode?: string | null;
  readonly fundAccountCode?: string | null;
  readonly supplierId?: string | null;
  readonly handlerUserId?: string | null;
  readonly projectCode?: string | null;
  readonly remark?: string;
  readonly fileIds?: readonly string[];
  readonly payeeName?: string | null;
  readonly payeeAccountNo?: string | null;
  readonly payeeBankName?: string | null;
  readonly payeeBankCode?: string | null;
  readonly issuerName?: string | null;
  readonly invoiceNo?: string | null;
  readonly confirm?: boolean;
}
export interface UpdateFinanceInput {
  readonly date?: string;
  readonly amount?: number;
  readonly lines?: readonly FinanceLineInput[];
  /** 改草稿时可切绑定方式；非草稿由 update 入口按 FINANCE_NOT_DRAFT 拒绝。 */
  readonly bindMode?: BindMode;
  readonly typeCode?: string | null;
  readonly fundAccountCode?: string | null;
  readonly supplierId?: string | null;
  readonly handlerUserId?: string | null;
  readonly projectCode?: string | null;
  readonly remark?: string;
  readonly fileIds?: readonly string[];
  readonly payeeName?: string | null;
  readonly payeeAccountNo?: string | null;
  readonly payeeBankName?: string | null;
  readonly payeeBankCode?: string | null;
  readonly issuerName?: string | null;
  readonly invoiceNo?: string | null;
}

export interface FinanceReader {
  list(kind: FinanceKind, query: FinancePageQuery): Promise<{
    items: readonly FinanceRecord[]; total: number;
  }>;
  detail(kind: FinanceKind, id: string): Promise<FinanceRecord | undefined>;
  payable(query: FinancePageQuery): Promise<{
    items: readonly PayableOrder[]; total: number;
  }>;
  supplierOptions(query: FinancePageQuery): Promise<{
    items: readonly SupplierRef[]; total: number;
  }>;
  /** RS-FIN-019：财务侧采购物品入库追踪表（只读）。 */
  deliveryTracking(): Promise<readonly DeliveryTrackingRow[]>;
}

export interface FinanceMutations {
  create(
    kind: FinanceKind, input: CreateFinanceInput, byUserId: string,
    transaction?: DatabaseConnection, log?: FinanceLogCall,
  ): Promise<FinanceRecord>;
  update(
    kind: FinanceKind, id: string, input: UpdateFinanceInput, byUserId: string,
    log?: FinanceLogCall,
  ): Promise<FinanceRecord>;
  confirm(
    kind: FinanceKind, id: string, byUserId: string,
    transaction?: DatabaseConnection, log?: FinanceLogCall,
  ): Promise<FinanceRecord>;
  void(
    kind: FinanceKind, id: string, byUserId: string, log?: FinanceLogCall, reason?: string,
  ): Promise<FinanceRecord>;
}

/** 本批端点从会话取到的操作人与请求标识；别的调用方不传，就不记操作记录。 */
export interface FinanceLogCall {
  readonly actor: OperationActor;
  readonly requestId: string;
  /** 代建场景写明来源；普通建单不传，reason 仍是 null。 */
  readonly reason?: string;
}

const OPLOG_DOC_TYPE: Readonly<Record<FinanceKind, string>> = {
  expense: 'expenses',
  invoiceReceipt: 'invoiceReceipts',
};
const OPLOG_WHITELIST = [
  'expenseDate', 'invoiceDate', 'amount', 'totalAmount', 'typeCode',
  'fundAccountCode', 'projectCode', 'remark', 'status', 'bindMode',
] as const;
const OPLOG_SENSITIVE = [
  'payeeName', 'payeeAccountNo', 'payeeBankName', 'payeeBankCode',
  'issuerName', 'invoiceNo', 'handlerUserId',
] as const;
const dayOf = (value: string | Date | null | undefined): string =>
  value === null || value === undefined ? '' : String(value).slice(0, 10);

/** 白名单字段存改前改后值；其余字段（含敏感字段）只记「改过」，宁可少报值。 */
function changesOf(
  values: Readonly<Record<string, unknown>>,
  before: Readonly<Record<string, unknown>> | null,
  whitelist: readonly string[],
  sensitive: readonly string[],
): ChangeEntry[] {
  const changed: ChangeEntry[] = [];
  for (const [field, value] of Object.entries(values)) {
    if (value === undefined) continue;
    if (sensitive.includes(field) || !whitelist.includes(field)) {
      changed.push({ field, changed: true });
    } else {
      changed.push({
        field,
        ...(before !== null && before[field] !== undefined ? { before: before[field] } : {}),
        after: value,
      });
    }
  }
  return changed;
}

const CONFIG: Readonly<Record<FinanceKind, {
  header: string; headerTable: string; lines: string; lineTable: string;
  date: 'expense_date' | 'invoice_date'; prefix: string;
  before: 'paid_before' | 'invoiced_before'; writeBack: 'paid_amount' | 'invoiced_amount';
  ownerType: string; dictType: string;
}>> = {
  expense: {
    header: 'expenseRecords', headerTable: 'expense_records',
    lines: 'expenseRecordLines', lineTable: 'expense_record_lines',
    date: 'expense_date', prefix: CODE_PREFIXES.expense,
    before: 'paid_before', writeBack: 'paid_amount',
    ownerType: 'expense', dictType: 'expense_type',
  },
  invoiceReceipt: {
    header: 'invoiceReceiptRecords', headerTable: 'invoice_receipt_records',
    lines: 'invoiceReceiptRecordLines', lineTable: 'invoice_receipt_record_lines',
    date: 'invoice_date', prefix: CODE_PREFIXES.invoiceReceipt,
    before: 'invoiced_before', writeBack: 'invoiced_amount',
    ownerType: 'invoice_receipt', dictType: 'invoice_type',
  },
};

interface HeaderRow {
  id: string;
  doc_no: string;
  expense_date?: string | Date;
  invoice_date?: string | Date;
  status: string;
  expense_type_code?: string | null;
  fund_account_code?: string | null;
  invoice_type_code?: string | null;
  issuer_name?: string | null;
  invoice_no?: string | null;
  payee_name: string | null;
  supplier_id: string | null;
  payee_account_no?: string | null;
  payee_bank_name?: string | null;
  payee_bank_code?: string | null;
  bind_mode: string;
  handler_user_id: string | null;
  project_code: string | null;
  currency_code?: string | null;
  remark: string;
  total_amount: string | number;
  created_by_id: string;
  confirmed_at: string | Date | null;
  voided_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}
interface LineRow {
  id: string;
  record_id: string;
  purchase_order_id: string | null;
  payable_recon_id: string | null;
  sales_order_id?: string | null;
  order_payable_amount: string | number;
  paid_before?: string | number;
  invoiced_before?: string | number;
  amount: string | number;
  note: string | null;
  request_amount?: string | number | null;
  request_paid_amount?: string | number | null;
  source_request_doc_no?: string | null;
}
interface OrderRow {
  id: string;
  order_no: string;
  order_date: string | Date;
  status: string;
  supplier_id: string | null;
  payable_total: string | number | null;
  paid_amount: string | number;
  invoiced_amount: string | number;
}

const num = (value: unknown): number => Number(value);
const iso = (value: string | Date | null | undefined): string | null =>
  value === null || value === undefined
    ? null
    : value instanceof Date ? value.toISOString() : String(value);
const day = (value: string | Date): string => dateOnly(value);
const nullableNum = (value: unknown): number | null =>
  value === null || value === undefined ? null : num(value);

async function countOf(base: Knex.QueryBuilder): Promise<number> {
  const row = (await base.clone().clear('select').count('* as count').first()) as
    | { count?: string | number }
    | undefined;
  return Number(row?.count ?? 0);
}

/** R-096：供应商档案 + 实体；收款三列在供应商档案上，名称在实体上。 */
async function supplierOf(
  knex: Knex,
  id: string | null,
): Promise<SupplierRef | null> {
  if (id === null) return null;
  const row = (await knex('suppliers as s')
    .join('business_entities as e', 'e.id', 's.entity_id')
    .select(
      's.id as id', 's.code as code', 'e.name as name',
      's.payee_account_no as payeeAccountNo',
      's.payee_bank_name as payeeBankName',
      's.payee_bank_code as payeeBankCode',
    )
    .where('s.id', id).first()) as {
      id: string; code: string; name: string;
      payeeAccountNo?: string | null; payeeBankName?: string | null; payeeBankCode?: string | null;
    } | undefined;
  if (row === undefined) return null;
  return {
    id: row.id, code: row.code, name: row.name,
    payeeAccountNo: row.payeeAccountNo ?? null,
    payeeBankName: row.payeeBankName ?? null,
    payeeBankCode: row.payeeBankCode ?? null,
  };
}

async function personOf(knex: Knex, userId: string | null): Promise<PersonRef | null> {
  if (userId === null) return null;
  const row = await knex<{ id: string; name: string | null }>('user')
    .select('id', 'name').where({ id: userId }).first();
  return { userId, name: row?.name ?? userId };
}

async function labelsOf(
  knex: Knex,
  pairs: readonly (readonly [string, string | null])[],
): Promise<Map<string, string>> {
  const wanted = [...new Set(pairs.filter(([, code]) => code !== null).map(([type, code]) => `${type}|${code}`))];
  if (wanted.length === 0) return new Map();
  const result = await knex.raw<{ rows?: { dict_type: string; code: string; name: string }[] }>(
    'select dict_type, code, name from biz_dict_entries',
  );
  return new Map((result.rows ?? [])
    .filter((entry) => wanted.includes(`${entry.dict_type}|${entry.code}`))
    .map((entry) => [`${entry.dict_type}|${entry.code}`, entry.name]));
}

function lineView(
  kind: FinanceKind, row: LineRow, orderNos: Map<string, string>, saleOrderNos: Map<string, string>,
): FinanceLine {
  const salesOrderId = row.sales_order_id ?? null;
  return {
    id: row.id,
    recordId: row.record_id,
    purchaseOrderId: row.purchase_order_id ?? '',
    payableReconId: row.payable_recon_id ?? null,
    salesOrderId,
    orderNo: salesOrderId !== null
      ? saleOrderNos.get(salesOrderId) ?? ''
      : row.purchase_order_id === null ? '' : orderNos.get(row.purchase_order_id) ?? '',
    orderPayableAmount: num(row.order_payable_amount),
    paidBefore: kind === 'expense' ? num(row.paid_before ?? 0) : 0,
    invoicedBefore: kind === 'invoiceReceipt' ? num(row.invoiced_before ?? 0) : 0,
    amount: num(row.amount),
    note: row.note,
    requestAmount: row.request_amount === null || row.request_amount === undefined ? null : num(row.request_amount),
    requestPaidAmount: row.request_paid_amount === null || row.request_paid_amount === undefined ? null : num(row.request_paid_amount),
    sourceRequestDocNo: row.source_request_doc_no ?? null,
  };
}

type FinanceInputLike = {
  readonly bindMode?: string;
  readonly lines?: readonly FinanceLineInput[];
  readonly amount?: number;
  readonly supplierId?: string | null;
};

export class DatabaseFinanceReader implements FinanceReader {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly docFiles: DocFiles,
  ) {}

  private async knex(): Promise<Knex> {
    return await this.database.connection().client<Knex>();
  }

  public async list(kind: FinanceKind, query: FinancePageQuery) {
    const config = CONFIG[kind];
    const knex = await this.knex();
    const base = knex<HeaderRow>(config.headerTable).modify((builder) => {
      if (query.status !== undefined) void builder.where('status', query.status);
      if (query.supplierId !== undefined) void builder.where('supplier_id', query.supplierId);
      if (query.typeCode !== undefined) {
        void builder.where(kind === 'expense' ? 'expense_type_code' : 'invoice_type_code', query.typeCode);
      }
      if (query.projectCode !== undefined) void builder.where('project_code', query.projectCode);
      if (query.fundAccountCode !== undefined) void builder.where('fund_account_code', query.fundAccountCode);
      if (query.handlerUserId !== undefined) void builder.where('handler_user_id', query.handlerUserId);
      if (query.initiatorUserId !== undefined) void builder.where('created_by_id', query.initiatorUserId);
      if (query.currencyCode !== undefined) void builder.where('currency_code', query.currencyCode);
      if (query.invoiceNo !== undefined) void builder.whereILike('invoice_no', `%${query.invoiceNo}%`);
      if (query.from !== undefined) void builder.where(config.date, '>=', query.from);
      if (query.to !== undefined) void builder.where(config.date, '<=', query.to);
      if (query.q !== undefined && query.q !== '') {
        void builder.where((inner) => {
          inner
            .whereILike('doc_no', `%${query.q}%`)
            .orWhereILike(kind === 'expense' ? 'payee_name' : 'issuer_name', `%${query.q}%`)
            .orWhereILike('remark', `%${query.q}%`);
          if (kind === 'invoiceReceipt') inner.orWhereILike('invoice_no', `%${query.q}%`);
        });
      }
      // R-021 条目 11：行上绑了这张采购订单的单据才回；不带时行为逐字不变。
      if (query.purchaseOrderId !== undefined) {
        void builder.whereIn(
          'id',
          knex(config.lineTable)
            .select('record_id')
            .where('purchase_order_id', query.purchaseOrderId),
        );
      }
      // RS-SAL-022：支出页签只回行上绑了这张销售订单的单据；不带时行为逐字不变。
      if (kind === 'expense' && query.salesOrderId !== undefined) {
        void builder.whereIn(
          'id',
          knex(config.lineTable).select('record_id').where('sales_order_id', query.salesOrderId),
        );
      }
    });
    const total = await countOf(base);
    const rows = (await base.clone()
      .orderBy(config.date, 'desc').orderBy('id', 'asc')
      .limit(query.pageSize).offset((query.page - 1) * query.pageSize)) as HeaderRow[];
    const requestDocNos = kind === 'expense'
      ? await this.sourceRequestDocNos(knex, rows.map((row) => row.id))
      : new Map<string, string>();
    return {
      total,
      items: await Promise.all(rows.map(async (row) => this.view(
        kind, knex, row, [], false, requestDocNos.get(row.id) ?? null,
      ))),
    };
  }

  public async detail(kind: FinanceKind, id: string, knexArg?: Knex) {
    const knex = knexArg ?? await this.knex();
    const row = await knex<HeaderRow>(CONFIG[kind].headerTable).where({ id }).first();
    if (row === undefined) return undefined;
    const lines = await knex<LineRow>(CONFIG[kind].lineTable)
      .where({ record_id: id }).orderBy('id', 'asc');
    const requestDocNo = kind === 'expense'
      ? (await this.sourceRequestDocNos(knex, [id])).get(id) ?? null
      : null;
    return await this.view(kind, knex, row, lines, true, requestDocNo);
  }

  /**
   * RS-FIN-003③：支出记录上的来源请款单号，沿 R-066 的既有回链读，不落新列。
   * 转出的支出没有明细行（`bindMode=none`），行上的 `source_request_doc_no` 没有承载行；
   * 一张支出最多由一张请款单转出（服务层保证），多行时取最早建的那张，避免响应漂移。
   */
  private async sourceRequestDocNos(
    knex: Knex,
    recordIds: readonly string[],
  ): Promise<Map<string, string>> {
    if (recordIds.length === 0) return new Map();
    const rows = await knex<{ expense_record_id: string; doc_no: string }>('finance_request_docs')
      .select('expense_record_id', 'doc_no')
      .whereIn('expense_record_id', recordIds)
      .orderBy('created_at', 'asc');
    const byRecordId = new Map<string, string>();
    for (const row of rows) {
      if (!byRecordId.has(row.expense_record_id)) byRecordId.set(row.expense_record_id, row.doc_no);
    }
    return byRecordId;
  }

  private async view(
    kind: FinanceKind,
    knex: Knex,
    row: HeaderRow,
    lines: readonly LineRow[] | undefined,
    withDetail: boolean,
    sourceRequestDocNo: string | null = null,
  ): Promise<FinanceRecord> {
    const config = CONFIG[kind];
    const orderIds = lines === undefined
      ? []
      : [...new Set(lines.map((line) => line.purchase_order_id).filter((id): id is string => id !== null))];
    const orderNos = new Map<string, string>();
    if (orderIds.length > 0) {
      const orders = await knex('purchase_orders')
        .select('id', 'order_no').whereIn('id', orderIds) as unknown as readonly { id: string; order_no: string }[];
      for (const order of orders) orderNos.set(order.id, order.order_no);
    }
    // RS-FIN-004：销售订单的单号同样只读联表，不落列。
    const saleOrderIds = lines === undefined
      ? []
      : [...new Set(lines.map((line) => line.sales_order_id).filter((id): id is string => id !== null && id !== undefined))];
    const saleOrderNos = new Map<string, string>();
    if (saleOrderIds.length > 0) {
      const orders = await knex('sales_orders')
        .select('id', 'order_no').whereIn('id', saleOrderIds) as unknown as readonly { id: string; order_no: string }[];
      for (const order of orders) saleOrderNos.set(order.id, order.order_no);
    }
    const labels = await labelsOf(knex, [
      ['project', row.project_code],
      [config.dictType, kind === 'expense' ? row.expense_type_code ?? null : row.invoice_type_code ?? null],
      ...(kind === 'expense' ? [['fund_account', row.fund_account_code ?? null] as const] : []),
    ]);
    const common = {
      id: row.id,
      docNo: row.doc_no,
      date: day(config.date === 'expense_date' ? row.expense_date! : row.invoice_date!),
      status: row.status as FinanceStatus,
      payeeName: row.payee_name,
      supplier: await supplierOf(knex, row.supplier_id),
      bindMode: row.bind_mode as BindMode,
      handler: await personOf(knex, row.handler_user_id),
      projectCode: row.project_code,
      projectLabel: row.project_code === null ? null : labels.get(`project|${row.project_code}`) ?? null,
      currencyCode: row.currency_code ?? null,
      remark: row.remark,
      totalAmount: num(row.total_amount),
      confirmedAt: iso(row.confirmed_at),
      voidedAt: iso(row.voided_at),
      createdAt: String(iso(row.created_at)),
      updatedAt: String(iso(row.updated_at)),
      ...(withDetail ? {
        lines: (lines ?? []).map((line) => lineView(kind, line, orderNos, saleOrderNos)),
        files: await this.docFiles.filesOf(knex, config.ownerType, row.id),
      } : { lines: [] }),
    };
    if (kind === 'expense') {
      return {
        ...common,
        expenseTypeCode: row.expense_type_code ?? null,
        expenseTypeLabel: row.expense_type_code === null
          ? null
          : labels.get(`${config.dictType}|${row.expense_type_code}`) ?? null,
        fundAccountCode: row.fund_account_code ?? null,
        fundAccountLabel: row.fund_account_code === null
          ? null
          : labels.get(`fund_account|${row.fund_account_code}`) ?? null,
        payeeAccountNo: row.payee_account_no ?? null,
        payeeBankName: row.payee_bank_name ?? null,
        payeeBankCode: row.payee_bank_code ?? null,
        sourceRequestDocNo,
      };
    }
    return {
      ...common,
      invoiceTypeCode: row.invoice_type_code ?? null,
      invoiceTypeLabel: row.invoice_type_code === null
        ? null
        : labels.get(`${config.dictType}|${row.invoice_type_code}`) ?? null,
      issuerName: row.issuer_name,
      invoiceNo: row.invoice_no,
    };
  }

  /**
   * RS-FIN-019（财务侧，不动报表域）：采购物品入库追踪表。
   * 口径照 R-065.md:672-700 与「待确认 4」的甲：已入库取订单行回写列，退货取已过账退货单，
   * 实际入库 = 已入库 − 退货（不小于 0），未入库 = 采购 − 实际入库；
   * 交付日期过今天且未入齐算超期，超期天数是自然日数；状态同销16 的 shipped/partial/none。
   * 只读、不落表：全部是现有列的函数，报表中心的同类定义由 RPT 片负责，这里不碰。
   */
  public async deliveryTracking(): Promise<readonly DeliveryTrackingRow[]> {
    const knex = await this.knex();
    const orders = await knex('purchase_orders').whereNotIn('status', ['draft', 'cancelled'])
      .select('id', 'order_no', 'order_date', 'supplier_id', 'project_code') as unknown as readonly {
        id: string; order_no: string; order_date: string | Date; supplier_id: string | null;
        project_code: string | null;
      }[];
    const lines = await knex('purchase_order_lines').select(
      'id', 'order_id', 'item_id', 'qty', 'received_qty', 'delivery_date', 'price',
    ) as unknown as readonly {
      id: string; order_id: string; item_id: string; qty: string | number;
      received_qty: string | number; delivery_date: string | Date | null;
      price: string | number | null;
    }[];
    const items = await knex('items').select('id', 'code', 'name', 'spec', 'unit_code', 'barcode', 'category_code') as unknown as readonly {
      id: string; code: string; name: string; spec: string | null; unit_code: string;
      barcode: string | null; category_code: string | null;
    }[];
    const returns = await knex('return_doc_lines as l')
      .join('return_docs as d', 'd.id', 'l.doc_id')
      .where('d.status', 'posted')
      .whereNotNull('l.source_line_id')
      .select('l.source_line_id', 'l.return_qty') as unknown as readonly {
        source_line_id: string | null; return_qty: string | number;
      }[];
    const suppliers = await knex('suppliers as s').join('business_entities as e', 'e.id', 's.entity_id')
      .select('s.id', 's.code', 'e.name') as unknown as readonly {
        id: string; code: string; name: string;
      }[];

    const returnByLine = new Map<string, number>();
    for (const row of returns) {
      if (row.source_line_id === null) continue;
      returnByLine.set(row.source_line_id, (returnByLine.get(row.source_line_id) ?? 0) + num(row.return_qty));
    }
    const itemById = new Map(items.map((item) => [item.id, item]));
    const supplierById = new Map(suppliers.map((supplier) => [supplier.id, supplier]));
    const orderById = new Map(orders.map((order) => [order.id, order]));
    const today = dateOnly(new Date());
    const rows: DeliveryTrackingRow[] = [];
    for (const line of lines) {
      const order = orderById.get(line.order_id);
      const item = itemById.get(line.item_id);
      if (order === undefined || item === undefined) continue;
      const qty = num(line.qty);
      const doneQty = num(line.received_qty);
      const returnQty = returnByLine.get(line.id) ?? 0;
      const actualQty = Math.max(0, doneQty - returnQty);
      const pendingQty = Math.max(0, qty - actualQty);
      const deliveryDate = line.delivery_date === null || line.delivery_date === undefined
        ? null : day(line.delivery_date);
      const overdue = deliveryDate !== null && deliveryDate < today && pendingQty > 0;
      const overdueDays = deliveryDate === null
        ? null
        : Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${deliveryDate}T00:00:00Z`)) / 86_400_000);
      const price = line.price === null || line.price === undefined ? null : num(line.price);
      rows.push({
        order: { id: order.id, no: order.order_no, date: day(order.order_date) },
        partner: order.supplier_id === null ? null : (supplierById.get(order.supplier_id) ?? null),
        item: {
          id: item.id, code: item.code, name: item.name, spec: item.spec,
          unitCode: item.unit_code, barcode: item.barcode, categoryCode: item.category_code,
        },
        taxIncludedPrice: price,
        qty,
        taxIncludedAmount: price === null ? null : roundAmount(price * qty, 2),
        doneQty, returnQty, actualQty, pendingQty,
        projectCode: order.project_code,
        deliveryDate,
        deliveryStatus: pendingQty <= 0 && qty > 0 ? 'shipped' : doneQty > 0 ? 'partial' : 'none',
        overdue,
        overdueDays,
      });
    }
    return rows;
  }

  public async payable(query: FinancePageQuery) {
    const knex = await this.knex();
    const base = knex<OrderRow>('purchase_orders').modify((builder) => {
      void builder.whereNotIn('status', ['draft', 'cancelled']);
      if (query.supplierId !== undefined) void builder.where('supplier_id', query.supplierId);
      if (query.status !== undefined) void builder.where('status', query.status);
      if (query.q !== undefined && query.q !== '') {
        const term = query.q;
        void builder.where((inner) => {
          inner.whereILike('order_no', `%${term}%`).orWhereExists(partnerNameSubquery(
            knex,
            'suppliers',
            'purchase_orders.supplier_id',
            term,
          ));
        });
      }
    });
    const total = await countOf(base);
    const rows = (await base.clone()
      .orderBy('created_at', 'desc').orderBy('id', 'asc')
      .limit(query.pageSize).offset((query.page - 1) * query.pageSize)) as OrderRow[];
    const items: PayableOrder[] = [];
    for (const row of rows) {
      items.push({
        id: row.id,
        orderNo: row.order_no,
        orderDate: day(row.order_date),
        status: row.status,
        payableTotal: nullableNum(row.payable_total),
        paidAmount: num(row.paid_amount),
        invoicedAmount: num(row.invoiced_amount),
        unpaidAmount: row.payable_total === null
          ? null
          : roundAmount(num(row.payable_total) - num(row.paid_amount), 2),
        supplier: await supplierOf(knex, row.supplier_id),
      });
    }
    return { items, total };
  }

  public async supplierOptions(query: FinancePageQuery) {
    const knex = await this.knex();
    const base = knex('suppliers as s')
      .join('business_entities as e', 'e.id', 's.entity_id')
      .where('s.status', 'active')
      .modify((builder) => {
        if (query.q !== undefined && query.q !== '') {
          void builder.where((inner) => {
            inner.whereILike('s.code', `%${query.q}%`).orWhereILike('e.name', `%${query.q}%`);
          });
        }
      });
    const total = await countOf(base);
    const rows = (await base.clone()
      .select(
        's.id as id', 's.code as code', 'e.name as name',
        's.payee_account_no as payeeAccountNo',
        's.payee_bank_name as payeeBankName',
        's.payee_bank_code as payeeBankCode',
      )
      .orderBy('s.code', 'asc')
      .limit(query.pageSize).offset((query.page - 1) * query.pageSize)) as readonly {
        id: string; code: string; name: string;
        payeeAccountNo?: string | null; payeeBankName?: string | null; payeeBankCode?: string | null;
      }[];
    return {
      total,
      items: rows.map((row) => ({
        id: row.id, code: row.code, name: row.name,
        payeeAccountNo: row.payeeAccountNo ?? null,
        payeeBankName: row.payeeBankName ?? null,
        payeeBankCode: row.payeeBankCode ?? null,
      })),
    };
  }
}

export class DatabaseFinanceMutations implements FinanceMutations {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly codes: CodeService,
    private readonly docFiles: DocFiles,
    private readonly logger: WriteBackLogger = {
      warn: (bindings, message) => console.warn(message, bindings),
    },
  ) {}

  private async knex(tx?: DatabaseConnection): Promise<Knex> {
    return await (tx ?? this.database.connection()).client<Knex>();
  }

  private async inTransaction<T>(
    tx: DatabaseConnection | undefined,
    work: (tx: DatabaseConnection) => Promise<T>,
  ): Promise<T> {
    if (tx !== undefined) return await work(tx);
    return await this.database.transaction(work);
  }

  private async assertDicts(tx: DatabaseConnection, codes: readonly (readonly [string, string | null])[]): Promise<void> {
    try {
      for (const [type, code] of codes) {
        if (code !== null && code !== undefined) await assertActiveCodes(tx, type, [code]);
      }
    } catch (error) {
      if (error instanceof BizDictRuleError) fail('dict-code-invalid', error.code);
      throw error;
    }
  }

  private async assertPerson(knex: Knex, userId: string | null | undefined): Promise<void> {
    if (userId === null || userId === undefined) return;
    const row = await knex<{ user_id: string; status: string }>('employees')
      .select('user_id', 'status').where({ user_id: userId }).first();
    if (row === undefined || row.status !== 'active') fail('person-invalid', userId);
  }

  private async assertSupplier(knex: Knex, supplierId: string | null | undefined): Promise<void> {
    if (supplierId === null || supplierId === undefined) return;
    const row = await knex<{ id: string; status: string }>('suppliers')
      .select('id', 'status').where({ id: supplierId }).first();
    if (row === undefined || row.status !== 'active') {
      fail('partner-invalid', supplierId);
    }
  }

  /** 校验明细、算总额，并得到统一的订单输入。 */
  private async prepareLines(
    knex: Knex,
    _kind: FinanceKind,
    input: FinanceInputLike,
  ): Promise<{ lines: readonly FinanceLineInput[]; supplierId: string | null; total: number }> {
    if (input.bindMode !== undefined && !['purchase_order', 'none', 'payable_recon', 'sale_order'].includes(input.bindMode)) {
      return fail('line-invalid', 'bindMode');
    }
    const bindMode = input.bindMode ?? 'purchase_order';
    const lines: readonly FinanceLineInput[] = input.lines ?? [];
    const violations: LineViolation[] = [];
    let firstCode: FinanceRuleCode | undefined;
    let firstDetail: string | undefined;
    const mark = (row: number, field: string, code: FinanceRuleCode, why?: string): void => {
      firstCode ??= code;
      firstDetail ??= why;
      violations.push({ line: row, field });
    };
    const throwIfMarked = (): void => {
      if (violations.length > 0) fail(firstCode ?? 'line-invalid', firstDetail, violations);
    };
    // R-065 复刻波 2：绑应付对账单 —— 行只引用 payableReconId，供应商由对账单带出。
    if (bindMode === 'payable_recon') {
      if (lines.length === 0) return fail('line-invalid', 'empty');
      const seen = new Set<string>();
      const suppliers = new Set<string>();
      for (const [index, line] of lines.entries()) {
        const row = index + 1;
        if (
          typeof line.amount !== 'number' || !Number.isFinite(line.amount) ||
          line.amount <= 0 || roundAmount(line.amount, 2) !== line.amount ||
          (line.note ?? '').length > 500 ||
          (line.purchaseOrderId !== undefined && line.purchaseOrderId !== '')
        ) {
          mark(row, 'amount', 'line-invalid', 'amount');
          continue;
        }
        const reconId = line.payableReconId;
        if (reconId === null || reconId === undefined || reconId === '') {
          mark(row, 'payableReconId', 'line-invalid', 'recon');
          continue;
        }
        if (seen.has(reconId)) {
          mark(row, 'payableReconId', 'line-invalid', 'duplicated');
          continue;
        }
        seen.add(reconId);
        const recon = await knex<{ id: string; status: string; supplier_id: string }>('payable_recons')
          .select('id', 'status', 'supplier_id').where({ id: reconId }).first();
        if (recon === undefined || recon.status !== 'confirmed') {
          mark(row, 'payableReconId', 'recon-not-open', reconId);
          continue;
        }
        suppliers.add(recon.supplier_id);
      }
      throwIfMarked();
      if (suppliers.size > 1) return fail('supplier-mixed');
      return {
        lines,
        supplierId: [...suppliers][0] || null,
        total: roundAmount(lines.reduce((sum, line) => sum + line.amount, 0), 2),
      };
    }
    if (bindMode === 'sale_order') {
      // RS-FIN-004：只存「这张支出挂在哪些销售订单上」的关系。
      // 设计 R-065.md:227/483 把金额回写留给后片且未给口径，这里不碰销售订单的任何金额列，
      // 不替财务计算采购费用，供应商也不从销售订单推——按表单选的 supplierId 落库。
      if (lines.length === 0) return fail('line-invalid', 'empty');
      const seen = new Set<string>();
      for (const [index, line] of lines.entries()) {
        const row = index + 1;
        if (
          typeof line.amount !== 'number' || !Number.isFinite(line.amount) ||
          line.amount <= 0 || roundAmount(line.amount, 2) !== line.amount ||
          (line.note ?? '').length > 500
        ) {
          mark(row, 'amount', 'line-invalid', 'amount');
          continue;
        }
        const saleOrderId = line.salesOrderId;
        if (saleOrderId === null || saleOrderId === undefined || saleOrderId === '') {
          mark(row, 'salesOrderId', 'line-invalid', 'sale-order');
          continue;
        }
        if (seen.has(saleOrderId)) {
          mark(row, 'salesOrderId', 'line-invalid', 'duplicated');
          continue;
        }
        seen.add(saleOrderId);
        const order = await knex<{ id: string; status: string }>('sales_orders')
          .select('id', 'status').where({ id: saleOrderId }).first();
        if (order === undefined || order.status === 'draft' || order.status === 'cancelled') {
          mark(row, 'salesOrderId', 'order-not-payable', saleOrderId);
          continue;
        }
      }
      throwIfMarked();
      return {
        lines,
        supplierId: input.supplierId ?? null,
        total: roundAmount(lines.reduce((sum, line) => sum + line.amount, 0), 2),
      };
    }
    if (bindMode === 'purchase_order') {
      if (lines.length === 0) return fail('line-invalid', 'empty');
      const seen = new Set<string>();
      const suppliers = new Set<string>();
      for (const [index, line] of lines.entries()) {
        const row = index + 1;
        if (seen.has(line.purchaseOrderId)) {
          mark(row, 'purchaseOrderId', 'line-invalid', 'duplicated');
          continue;
        }
        seen.add(line.purchaseOrderId);
        if (
          typeof line.amount !== 'number' || !Number.isFinite(line.amount) ||
          line.amount <= 0 || roundAmount(line.amount, 2) !== line.amount ||
          (line.note ?? '').length > 500
        ) {
          mark(row, 'amount', 'line-invalid', 'amount');
          continue;
        }
        const order = await knex<OrderRow>('purchase_orders')
          .select('id', 'status', 'supplier_id').where({ id: line.purchaseOrderId }).first();
        if (order === undefined || order.status === 'draft' || order.status === 'cancelled') {
          mark(row, 'purchaseOrderId', 'order-not-payable', line.purchaseOrderId);
          continue;
        }
        suppliers.add(order.supplier_id ?? '');
      }
      throwIfMarked();
      if (suppliers.size > 1) return fail('supplier-mixed');
      return {
        lines,
        supplierId: [...suppliers][0] || null,
        total: roundAmount(lines.reduce((sum, line) => sum + line.amount, 0), 2),
      };
    }
    if (typeof input.amount !== 'number' || !Number.isFinite(input.amount) ||
        input.amount <= 0 || roundAmount(input.amount, 2) !== input.amount) {
      return fail('line-invalid', 'amount');
    }
    return { lines: [], supplierId: input.supplierId ?? null, total: input.amount };
  }

  private async insertLines(
    knex: Knex,
    kind: FinanceKind,
    recordId: string,
    lines: readonly FinanceLineInput[],
  ): Promise<void> {
    const config = CONFIG[kind];
    const ids = lines.map((line) => line.purchaseOrderId);
    const reconIds = lines.map((line) => line.payableReconId)
      .filter((id): id is string => id !== null && id !== undefined);
    const orders = ids.length === 0
      ? []
      : await knex<OrderRow>('purchase_orders')
        .select('id', 'payable_total', 'paid_amount', 'invoiced_amount')
        .whereIn('id', ids);
    const recons = reconIds.length === 0
      ? []
      : await knex<{ id: string; period_amount: string | number; reconciled_paid_amount: string | number; reconciled_invoice_amount: string | number }>('payable_recons')
        .select('id', 'period_amount', 'reconciled_paid_amount', 'reconciled_invoice_amount')
        .whereIn('id', reconIds);
    const byId = new Map(orders.map((order) => [order.id, order]));
    const reconById = new Map(recons.map((recon) => [recon.id, recon]));
    // RS-FIN-004：销售订单的优惠后金额做只读快照，金额回写口径未定，不写任何销售订单列。
    const saleOrderIds = lines.map((line) => line.salesOrderId)
      .filter((id): id is string => id !== null && id !== undefined);
    const saleOrders = saleOrderIds.length === 0
      ? []
      : await knex<{ id: string; payable_total: string | number | null }>('sales_orders')
        .select('id', 'payable_total').whereIn('id', saleOrderIds);
    const saleOrderById = new Map(saleOrders.map((order) => [order.id, order]));
    for (const line of lines) {
      const order = byId.get(line.purchaseOrderId);
      const recon = line.payableReconId === null || line.payableReconId === undefined
        ? undefined : reconById.get(line.payableReconId);
      const saleOrder = line.salesOrderId === null || line.salesOrderId === undefined
        ? undefined : saleOrderById.get(line.salesOrderId);
      const before = saleOrder !== undefined ? 0 : kind === 'expense'
        ? (order === undefined ? num(recon?.reconciled_paid_amount ?? 0) : num(order.paid_amount))
        : (order === undefined ? num(recon?.reconciled_invoice_amount ?? 0) : num(order.invoiced_amount));
      await knex(config.lineTable).insert({
        id: randomUUID(),
        record_id: recordId,
        purchase_order_id: line.salesOrderId !== null && line.salesOrderId !== undefined ? '' : line.purchaseOrderId,
        payable_recon_id: line.payableReconId ?? null,
        ...(kind === 'expense' ? { sales_order_id: line.salesOrderId ?? null } : {}),
        order_payable_amount: saleOrder !== undefined
          ? nullableNum(saleOrder.payable_total) ?? 0
          : order === undefined ? num(recon?.period_amount ?? 0) : nullableNum(order.payable_total) ?? 0,
        [config.before]: before,
        amount: line.amount,
        note: line.note ?? null,
      });
    }
  }

  /** 重算已付/已到票与对账单核销列：加锁与分摊都在 finance-writeback.ts 里统一做。 */
  private async writeBack(
    knex: Knex, kind: FinanceKind, orderIds: readonly string[], reconIds: readonly string[],
  ): Promise<void> {
    await writeBackPurchaseOrders(knex, kind, orderIds, reconIds, this.logger);
  }

  private async requireRecord(knex: Knex, kind: FinanceKind, id: string): Promise<HeaderRow> {
    const row = await knex<HeaderRow>(CONFIG[kind].headerTable)
      .where({ id }).forUpdate().first();
    if (row === undefined) return fail('finance-not-found', id);
    return row;
  }

  public async create(
    kind: FinanceKind,
    input: CreateFinanceInput,
    byUserId: string,
    transaction?: DatabaseConnection,
    log?: FinanceLogCall,
  ): Promise<FinanceRecord> {
    const config = CONFIG[kind];
    return await this.inTransaction(transaction, async (tx) => {
      const knex = await this.knex(tx);
      const { lines, supplierId, total } = await this.prepareLines(knex, kind, input);
      await this.assertDicts(tx, [
        [config.dictType, input.typeCode ?? null],
        ['project', input.projectCode ?? null],
        ...(kind === 'expense' ? [['fund_account', input.fundAccountCode ?? null] as const] : []),
      ]);
      await this.assertPerson(knex, input.handlerUserId);
      await this.assertSupplier(knex, supplierId);
      const docNo = await this.codes.nextCode(tx, config.prefix);
      const id = randomUUID();
      const now = new Date();
      await knex(config.headerTable).insert({
        id,
        doc_no: docNo,
        [config.date]: input.date,
        status: 'draft',
        [kind === 'expense' ? 'expense_type_code' : 'invoice_type_code']: input.typeCode ?? null,
        ...(kind === 'expense'
          ? {
              fund_account_code: input.fundAccountCode ?? null,
              payee_account_no: input.payeeAccountNo ?? null,
              payee_bank_name: input.payeeBankName ?? null,
              payee_bank_code: input.payeeBankCode ?? null,
            }
          : { issuer_name: input.issuerName ?? null, invoice_no: input.invoiceNo ?? null }),
        ...(kind === 'expense' ? { payee_name: input.payeeName ?? null } : {}),
        supplier_id: supplierId,
        bind_mode: input.bindMode,
        handler_user_id: input.handlerUserId ?? null,
        project_code: input.projectCode ?? null,
        remark: input.remark ?? '',
        total_amount: total,
        created_by_id: byUserId,
        created_at: now,
        updated_at: now,
      });
      await this.insertLines(knex, kind, id, lines);
      if (log !== undefined) {
        await recordOperation(knex, log.actor, {
          docType: OPLOG_DOC_TYPE[kind], docId: id, docNo,
          action: 'create',
          ...(log.reason === undefined ? {} : { reason: log.reason }),
          changeSummary: { changed: changesOf({
            totalAmount: total,
            [config.date === 'expense_date' ? 'expenseDate' : 'invoiceDate']: input.date,
            remark: input.remark, typeCode: input.typeCode,
            fundAccountCode: input.fundAccountCode, projectCode: input.projectCode,
            payeeName: input.payeeName, payeeAccountNo: input.payeeAccountNo,
            payeeBankName: input.payeeBankName, payeeBankCode: input.payeeBankCode,
            issuerName: input.issuerName, invoiceNo: input.invoiceNo,
            handlerUserId: input.handlerUserId,
          }, null, OPLOG_WHITELIST, OPLOG_SENSITIVE) },
          requestId: log.requestId,
          whitelist: OPLOG_WHITELIST,
          sensitiveFields: OPLOG_SENSITIVE,
        });
      }
      await this.docFiles.bind(knex, config.ownerType, id, input.fileIds, byUserId);
      if (input.confirm === true) {
        await this.confirmIn(knex, kind, id, byUserId);
        if (log !== undefined) {
          await recordOperation(knex, log.actor, {
            docType: OPLOG_DOC_TYPE[kind], docId: id, docNo: null,
            action: 'confirm',
            changeSummary: { changed: [{ field: 'status', before: 'draft', after: 'confirmed' }] },
            requestId: log.requestId,
            whitelist: OPLOG_WHITELIST,
            sensitiveFields: OPLOG_SENSITIVE,
          });
        }
      }
      return await this.detailIn(knex, kind, id);
    });
  }

  public async update(
    kind: FinanceKind,
    id: string,
    input: UpdateFinanceInput,
    byUserId: string,
    log?: FinanceLogCall,
  ): Promise<FinanceRecord> {
    const config = CONFIG[kind];
    return await this.inTransaction(undefined, async (tx) => {
      const knex = await this.knex(tx);
      const header = await this.requireRecord(knex, kind, id);
      if (header.status !== 'draft') {
        return fail(header.status === 'void' ? 'voided' : 'not-draft');
      }
      const patch: Record<string, unknown> = {};
      if (input.date !== undefined) patch[config.date] = input.date;
      if (input.typeCode !== undefined) {
        patch[kind === 'expense' ? 'expense_type_code' : 'invoice_type_code'] = input.typeCode;
      }
      if (kind === 'expense') {
        if (input.fundAccountCode !== undefined) patch.fund_account_code = input.fundAccountCode;
        if (input.payeeAccountNo !== undefined) patch.payee_account_no = input.payeeAccountNo;
        if (input.payeeBankName !== undefined) patch.payee_bank_name = input.payeeBankName;
        if (input.payeeBankCode !== undefined) patch.payee_bank_code = input.payeeBankCode;
      } else {
        if (input.issuerName !== undefined) patch.issuer_name = input.issuerName;
        if (input.invoiceNo !== undefined) patch.invoice_no = input.invoiceNo;
      }
      if (input.payeeName !== undefined) patch.payee_name = input.payeeName;
      if (input.bindMode !== undefined) patch.bind_mode = input.bindMode;
      if (input.handlerUserId !== undefined) patch.handler_user_id = input.handlerUserId;
      if (input.projectCode !== undefined) patch.project_code = input.projectCode;
      if (input.remark !== undefined) patch.remark = input.remark;
      await this.assertDicts(tx, [
        [config.dictType, input.typeCode ?? null],
        ['project', input.projectCode ?? null],
      ]);
      await this.assertPerson(knex, input.handlerUserId);
      const hasLines = input.lines !== undefined || input.amount !== undefined;
      const next = {
        ...header,
        bindMode: input.bindMode ?? (header.bind_mode as BindMode),
        typeCode: input.typeCode === undefined
          ? (kind === 'expense' ? header.expense_type_code ?? null : header.invoice_type_code ?? null)
          : input.typeCode,
        lines: input.lines,
        amount: input.amount,
      };
      const { lines, supplierId, total } = hasLines
        ? await this.prepareLines(knex, kind, next)
        : await this.prepareLines(knex, kind, {
          ...next, lines: await this.linesFrom(knex, kind, id),
        });
      await this.assertSupplier(knex, supplierId);
      patch.supplier_id = supplierId;
      patch.total_amount = total;
      patch.updated_at = new Date();
      if (hasLines) {
        await knex(config.lineTable).where({ record_id: id }).delete();
        await this.insertLines(knex, kind, id, lines);
      }
      await knex(config.headerTable).where({ id }).update(patch);
      if (log !== undefined) {
        const raw = header as unknown as Record<string, unknown>;
        await recordOperation(knex, log.actor, {
          docType: OPLOG_DOC_TYPE[kind], docId: id, docNo: String(header.doc_no),
          action: 'update',
          changeSummary: { changed: changesOf({
            totalAmount: total,
            ...(input.date === undefined ? {} : {
              [config.date === 'expense_date' ? 'expenseDate' : 'invoiceDate']: input.date,
            }),
            remark: input.remark, typeCode: input.typeCode,
            bindMode: input.bindMode,
            fundAccountCode: input.fundAccountCode, projectCode: input.projectCode,
            payeeName: input.payeeName, payeeAccountNo: input.payeeAccountNo,
            payeeBankName: input.payeeBankName, payeeBankCode: input.payeeBankCode,
            issuerName: input.issuerName, invoiceNo: input.invoiceNo,
            handlerUserId: input.handlerUserId,
          }, {
            totalAmount: num(raw.total_amount),
            [config.date === 'expense_date' ? 'expenseDate' : 'invoiceDate']: dayOf(raw[config.date] as string | Date | null),
            remark: raw.remark,
            typeCode: kind === 'expense' ? raw.expense_type_code : raw.invoice_type_code,
            bindMode: raw.bind_mode,
            fundAccountCode: raw.fund_account_code, projectCode: raw.project_code,
          }, OPLOG_WHITELIST, OPLOG_SENSITIVE) },
          requestId: log.requestId,
          whitelist: OPLOG_WHITELIST,
          sensitiveFields: OPLOG_SENSITIVE,
        });
      }
      await this.docFiles.bind(knex, config.ownerType, id, input.fileIds, byUserId);
      return await this.detailIn(knex, kind, id);
    });
  }

  private async linesFrom(knex: Knex, kind: FinanceKind, id: string): Promise<readonly FinanceLineInput[]> {
    const rows = await knex<LineRow>(CONFIG[kind].lineTable).where({ record_id: id });
    return rows.map((row) => ({
      purchaseOrderId: row.purchase_order_id ?? '',
      payableReconId: row.payable_recon_id,
      salesOrderId: row.sales_order_id ?? null,
      amount: num(row.amount),
      note: row.note,
    }));
  }

  /**
   * 用户 2026-12-03 裁决后新增：对账快照上逐单明示的核销金额之和，不能超过同一张对账单
   * 上已确认的支出 / 到票记录金额之和。设计没有写明「必须相等」还是「不能超过」，按后者做。
   */
  private async assertSettledWithinRecords(
    knex: Knex, reconIds: readonly string[],
  ): Promise<void> {
    for (const reconId of [...new Set(reconIds)].filter((id) => id !== '')) {
      const declared = await knex.raw<{ rows?: readonly { total: string | number }[] }>(
        'select coalesce(sum(settled_amount), 0) as total from recon_snapshot_lines where recon_id = ?',
        [reconId],
      );
      const settled = num(declared.rows?.[0]?.total ?? 0);
      if (settled <= 0) continue;
      // 一张对账单只有一列逐单核销金额，同时供付款腿与到票腿使用，校验按两腿已登记的金额合计。
      const recorded = await knex.raw<{ rows?: readonly { total: string | number }[] }>(
        `select coalesce(sum(amounts.amount), 0) as total from (
           select l.amount from expense_record_lines l
             join expense_records r on r.id = l.record_id
            where l.payable_recon_id = ? and r.status = 'confirmed'
           union all
           select l.amount from invoice_receipt_record_lines l
             join invoice_receipt_records r on r.id = l.record_id
            where l.payable_recon_id = ? and r.status = 'confirmed'
         ) amounts`,
        [reconId, reconId],
      );
      if (settled > num(recorded.rows?.[0]?.total ?? 0) + 0.005) fail('settled-overpaid', reconId);
    }
  }

  private async confirmIn(knex: Knex, kind: FinanceKind, id: string, _byUserId: string): Promise<void> {
    const header = await this.requireRecord(knex, kind, id);
    if (header.status === 'void') return fail('voided');
    if (header.status !== 'draft') return fail('not-draft');
    const lines = await this.linesFrom(knex, kind, id);
    const at = new Date();
    await knex(CONFIG[kind].headerTable).where({ id }).update({
      status: 'confirmed', confirmed_at: at, updated_at: at,
    });
    await this.assertSettledWithinRecords(
      knex,
      lines.map((line) => line.payableReconId).filter((id): id is string => id !== null && id !== undefined),
    );
    await this.writeBack(
      knex, kind,
      lines.map((line) => line.purchaseOrderId),
      lines.map((line) => line.payableReconId).filter((id): id is string => id !== null && id !== undefined),
    );
  }

  public async confirm(
    kind: FinanceKind, id: string, byUserId: string,
    transaction?: DatabaseConnection, log?: FinanceLogCall,
  ): Promise<FinanceRecord> {
    return await this.inTransaction(transaction, async (tx) => {
      const knex = await this.knex(tx);
      await this.confirmIn(knex, kind, id, byUserId);
      if (log !== undefined) {
        await recordOperation(knex, log.actor, {
          docType: OPLOG_DOC_TYPE[kind], docId: id, docNo: null,
          action: 'confirm',
          changeSummary: { changed: [{ field: 'status', before: 'draft', after: 'confirmed' }] },
          requestId: log.requestId,
          whitelist: OPLOG_WHITELIST,
          sensitiveFields: OPLOG_SENSITIVE,
        });
      }
      return await this.detailIn(knex, kind, id);
    });
  }

  public async void(
    kind: FinanceKind, id: string, _byUserId: string, log?: FinanceLogCall, reason?: string,
  ): Promise<FinanceRecord> {
    return await this.inTransaction(undefined, async (tx) => {
      const knex = await this.knex(tx);
      const header = await this.requireRecord(knex, kind, id);
      if (header.status === 'void') return fail('voided');
      const lines = await this.linesFrom(knex, kind, id);
      const at = new Date();
      await knex(CONFIG[kind].headerTable).where({ id }).update({
        status: 'void', voided_at: at, updated_at: at,
      });
      if (log !== undefined) {
        await recordOperation(knex, log.actor, {
          docType: OPLOG_DOC_TYPE[kind], docId: id, docNo: null,
          action: 'void', reason,
          changeSummary: { changed: [{ field: 'status', before: String(header.status), after: 'void' }] },
          requestId: log.requestId,
          whitelist: OPLOG_WHITELIST,
          sensitiveFields: OPLOG_SENSITIVE,
        });
      }
      await this.writeBack(
      knex, kind,
      lines.map((line) => line.purchaseOrderId),
      lines.map((line) => line.payableReconId).filter((id): id is string => id !== null && id !== undefined),
    );
      return await this.detailIn(knex, kind, id);
    });
  }

  private async detailIn(knex: Knex, kind: FinanceKind, id: string): Promise<FinanceRecord> {
    const config = CONFIG[kind];
    const row = await knex<HeaderRow>(config.headerTable).where({ id }).first();
    if (row === undefined) return fail('finance-not-found', id);
    const reader = new DatabaseFinanceReader(this.database, this.docFiles);
    const record = await reader.detail(kind, id, knex);
    if (record === undefined) return fail('finance-not-found', id);
    return record;
  }
}

export const financeReaderToken: ServiceToken<FinanceReader> =
  createServiceToken<FinanceReader>('app/finance-reader');
export const financeMutationsToken: ServiceToken<FinanceMutations> =
  createServiceToken<FinanceMutations>('app/finance-mutations');

export default class FinanceProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.finance';

  public override register(): void {
    this.app.container.singleton(financeReaderToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      return new DatabaseFinanceReader(database, this.app.container.resolve(docFilesToken));
    });
    this.app.container.singleton(financeMutationsToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      return new DatabaseFinanceMutations(
        database,
        this.app.container.resolve(codeServiceToken),
        this.app.container.resolve(docFilesToken),
        this.app.container.has(loggingToken)
          ? this.app.container.resolve(loggingToken).getLogger('finance-writeback')
          : { warn: (bindings, message) => console.warn(message, bindings) },
      );
    });
  }
}
