import type { Application } from '@nocobase/app-server/application';
import { databaseManagerToken, type DatabaseManager } from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';

import { type OperationLogCall } from '../helpers/operation-log-call.js';
import { recordOperation } from '../helpers/record-operation.js';
import { anyPartnerRefs } from './partner-refs.js';
import type { Knex } from 'knex';
import { dateOnly } from '../helpers/date-only.js';

/**
 * R-076：打印数据与痕迹。只查库，不授权（授权在路由上先做）；没有 `printPrice` 时
 * 调用方传 withPrice=false，provider 就不查、不回任何价格与金额键。
 *
 * 仓库在 stock_docs 头表上没有列，仓别取明细第一行的 warehouseId —— 与波 0 的表结构一致。
 * 单据日期、往来单位、人员、部门都只回名字与标识，不回邮箱、手机号、部门成员。
 */
/** R-079 接入批次⑥b：打印痕迹沿用 R-076 的表，操作记录另记一行 printMark。 */
const OPLOG_FIELDS = ['printCount', 'lastPrintedAt'] as const;
const OPLOG_SENSITIVE = ['lastPrintedBy'] as const;

export type PrintDocReason = 'internal_use' | 'sales_issue' | 'purchase_receipt';

/**
 * RS-MFG-012：工单打印走同一套打印视图，但没有三联与金额，也没有打印痕迹列。
 * 版式只回单头、工序行与签收处需要的事实，不带工价与人员联系方式。
 */
export interface PrintWorkOrderOperation {
  seq: number;
  code: string;
  name: string;
  workCenterName: string;
  planQty: number;
  goodQty: number;
  badQty: number;
  status: string;
}
export interface PrintWorkOrderData {
  docType: 'work_order';
  docNo: string;
  name: string | null;
  status: string;
  product: { code: string; name: string; spec: string | null; unitCode: string };
  planQty: number;
  demandDate: string | null;
  priority: string | null;
  ownerName: string;
  salesOrderNo: string;
  lockedBom: { docNo: string; version: string };
  remark: string;
  operations: PrintWorkOrderOperation[];
  printedAt: string;
}

export class DocPrintRuleError extends Error {
  public constructor(
    readonly code: 'doc-type-invalid' | 'doc-not-found' | 'mark-conflict',
    readonly detail?: string,
  ) {
    super(detail ?? `Document print rule violated: ${code}`);
    this.name = 'DocPrintRuleError';
  }
}

export interface PrintLine {
  seq: number;
  itemCode: string;
  itemName: string;
  spec: string | null;
  unit: string;
  qty: number;
  batchNo: string;
  productionDate: string | null;
  expiryDate: string | null;
  note: string | null;
  taxIncludedPrice?: number | null;
  taxExcludedPrice?: number | null;
  taxRate?: number | null;
  taxAmount?: number | null;
  taxIncludedAmount?: number | null;
  /** 未税金额，打印版式里的 `amount`。 */
  amount?: number | null;
}

export interface PrintData {
  docType: PrintDocReason;
  docNo: string;
  docDate: string | null;
  status: string;
  header: {
    warehouseName: string;
    partnerName: string;
    contactName: string;
    deliveryAddress: string;
    customerOrderNo: string;
    projectName: string;
    handlerName: string;
    takerDepartmentName: string;
    takerName: string;
    remark: string;
  };
  lines: PrintLine[];
  party: { name: string; contactName: string; phone: string };
  totals: {
    totalQty: number | null;
    payableTotal?: number | null;
    taxIncludedTotal?: number | null;
    taxExcludedTotal?: number | null;
    taxTotal?: number | null;
    discountAmount?: number | null;
  };
  amountInWords?: string;
  preparedBy: { id: string; name: string };
  printedAt: string;
  approval: {
    approver: '';
    approvedAt: '';
    approvalStatus: '';
    approvalFlow: '';
  };
  printCount: number;
}

export interface PrintMarkResult {
  docNo: string;
  printCount: number;
  lastPrintedAt: string;
  lastPrintedBy: string;
}

export interface DocPrintService {
  read(docNo: string, reason: PrintDocReason, withPrice: boolean): Promise<PrintData>;
  /** RS-MFG-012：工单打印数据；工单没有打印痕迹列，也不走 mark。 */
  readWorkOrder(docNo: string): Promise<PrintWorkOrderData>;
  mark(docNo: string, reason: PrintDocReason, byUserId: string, log?: OperationLogCall, docType?: string): Promise<PrintMarkResult>;
}

interface DocRow {
  id: string;
  doc_no: string;
  doc_type: string;
  reason: string;
  status: string;
  remark: string;
  doc_date: string | Date | null;
  partner_id: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  delivery_address: string | null;
  customer_order_no: string | null;
  project_code: string | null;
  handler_user_id: string | null;
  taker_department_id: string | null;
  taker_user_id: string | null;
  created_by_id: string;
  discount_amount: string | number | null;
  total_qty: string | number | null;
  tax_included_total: string | number | null;
  tax_excluded_total: string | number | null;
  tax_total: string | number | null;
  payable_total: string | number | null;
  print_count: string | number;
  last_printed_at: string | Date | null;
  last_printed_by: string | null;
}

interface LineRow {
  id: string;
  doc_id: string;
  item_id: string;
  warehouse_id: string;
  batch_no: string;
  qty: string | number;
  production_date: string | Date | null;
  expiry_date: string | Date | null;
  note: string | null;
  tax_included_price: string | number | null;
  tax_excluded_price: string | number | null;
  tax_rate: string | number | null;
  tax_excluded_amount: string | number | null;
  tax_amount: string | number | null;
  tax_included_amount: string | number | null;
}

interface RefRow { id: string; name: string | null; code?: string | null; }
interface ItemRef extends RefRow { spec: string | null; unitCode: string }

/** RS-MFG-012：工单打印读取的原始行（snake_case，与 stock_docs 的写法一致）。 */
interface WorkOrderPrintRow {
  id: string;
  doc_no: string;
  name: string | null;
  status: string;
  product_id: string;
  plan_qty: string | number | null;
  demand_date: string | Date | null;
  priority: string | null;
  sales_order_id: string | null;
  locked_bom_id: string;
  owner_user_id: string | null;
  remark: string | null;
}
interface WorkOrderPrintOperationRow {
  work_order_id: string;
  step_no: number;
  operation_id: string;
  plan_qty: string | number | null;
  good_qty: string | number | null;
  bad_qty: string | number | null;
  status: string;
}
interface WorkOrderPrintItemRef {
  id: string;
  code: string;
  name: string;
  spec: string | null;
  unitCode: string;
}
interface WorkOrderPrintOperationRef {
  id: string;
  code: string | null;
  name: string | null;
  default_work_center_id: string | null;
}

const num = (value: string | number | null | undefined): number | null =>
  value === null || value === undefined ? null : Number(value);
const text = (value: string | null | undefined): string => value ?? '';
const day = (value: string | Date | null | undefined): string | null =>
  value === null || value === undefined ? null : dateOnly(value);

/** Asia/Shanghai 当前时刻，ISO 形状带 +08:00；不依赖进程时区。 */
export function shanghaiNow(): string {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().replace('Z', '+08:00');
}

const DIGITS = ['零', '壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖'] as const;
const UNITS = ['', '拾', '佰', '仟'] as const;
const SECTIONS = ['', '万', '亿', '兆'] as const;

function integerInWords(integer: number): string {
  if (integer === 0) return '零';
  const groups: number[] = [];
  let rest = integer;
  while (rest > 0) {
    groups.push(rest % 10000);
    rest = Math.floor(rest / 10000);
  }
  const parts: string[] = [];
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const group = groups[index] ?? 0;
    const section = SECTIONS[index] ?? '';
    if (group === 0) {
      if (parts.length > 0 && !(parts[parts.length - 1] ?? '').endsWith('零')) parts.push('零');
      continue;
    }
    let piece = '';
    let zero = false;
    for (let digitIndex = 3; digitIndex >= 0; digitIndex -= 1) {
      const digit = Math.floor(group / 10 ** digitIndex) % 10;
      if (digit === 0) {
        zero = true;
      } else {
        if (zero && piece !== '') piece += '零';
        piece += (DIGITS[digit] ?? '') + (UNITS[digitIndex] ?? '');
        zero = false;
      }
    }
    parts.push(piece + section);
  }
  return parts.join('').replace(/零+$/u, '');
}

/** 人民币大写：按 payableTotal（优惠后金额）算，两位小数，角分与「整」按财务口径。 */
export function amountInWords(value: number | null | undefined): string | undefined {
  if (value === null || value === undefined || !Number.isFinite(value)) return undefined;
  const total = Math.round((Number(value.toPrecision(15)) + Number.EPSILON) * 100);
  const yuan = Math.floor(total / 100);
  const jiao = Math.floor((total % 100) / 10);
  const fen = total % 10;
  let textValue = `${integerInWords(yuan)}元`;
  if (jiao === 0 && fen === 0) return `${textValue}整`;
  if (jiao > 0) textValue += `${DIGITS[jiao]}角`;
  else if (fen > 0) textValue += '零';
  if (fen > 0) textValue += `${DIGITS[fen]}分`;
  return textValue;
}

export class DatabaseDocPrintService implements DocPrintService {
  public constructor(private readonly database: DatabaseManager) {}

  private async knex(): Promise<Knex> {
    return await this.database.connection().client<Knex>();
  }

  public async read(
    docNo: string,
    reason: PrintDocReason,
    withPrice: boolean,
  ): Promise<PrintData> {
    const knex = await this.knex();
    const row = await knex<DocRow>('stock_docs').where({ doc_no: docNo, reason }).first();
    if (row === undefined) throw new DocPrintRuleError('doc-not-found');
    const lines = await knex<LineRow>('stock_doc_lines')
      .where({ doc_id: row.id })
      .orderBy('id', 'asc');
    const itemIds = [...new Set(lines.map((line) => line.item_id))];
    const warehouseIds = [...new Set(lines.map((line) => line.warehouse_id))];
    const userIds = [...new Set(
      [row.handler_user_id, row.taker_user_id, row.created_by_id].filter(
        (id): id is string => id !== null && id !== '',
      ),
    )];
    const refs = await Promise.all([
      itemIds.length === 0
        ? []
        : knex<ItemRef>('items').select('id', 'code', 'name', 'spec', 'unit_code as unitCode').whereIn('id', itemIds),
      warehouseIds.length === 0
        ? []
        : knex<RefRow>('warehouses').select('id', 'name').whereIn('id', warehouseIds),
      userIds.length === 0
        ? []
        : knex<RefRow>('user').select('id', 'name').whereIn('id', userIds),
      row.taker_department_id === null
        ? []
        : knex<{ id: string; title: string }>('departments')
            .select('id', 'title')
            .where('id', row.taker_department_id),
      row.partner_id === null
        ? new Map<string, { id: string; code: string; name: string }>()
        : anyPartnerRefs(
          knex,
          [row.partner_id],
          row.doc_type === 'in' ? 'suppliers' : 'customers',
        ),
      row.project_code === null
        ? []
        : knex<RefRow & { dict_type: string }>('biz_dict_entries')
            .select('id', 'name')
            .where({ dict_type: 'project', code: row.project_code }),
    ]);
    const items = refs[0] as ItemRef[];
    const warehouses = refs[1] as RefRow[];
    const users = refs[2] as RefRow[];
    const departments = refs[3] as { id: string; title: string }[];
    const partnerNames = refs[4] as Map<string, { id: string; code: string; name: string }>;
    const projects = refs[5] as RefRow[];
    const itemsById = new Map(items.map((item) => [item.id, item]));
    const warehousesById = new Map(warehouses.map((warehouse) => [warehouse.id, warehouse]));
    const usersById = new Map(users.map((user) => [user.id, user]));
    const userName = (id: string | null): string =>
      id === null ? '' : usersById.get(id)?.name ?? id;
    const partnerName = row.partner_id === null
      ? ''
      : partnerNames.get(row.partner_id)?.name ?? '';

    const printedLines: PrintLine[] = lines.map((line, index) => {
      const item = itemsById.get(line.item_id);
      const base: PrintLine = {
        seq: index + 1,
        itemCode: item?.code ?? line.item_id,
        itemName: item?.name ?? line.item_id,
        spec: item?.spec ?? null,
        unit: item?.unitCode ?? '',
        qty: Number(line.qty),
        batchNo: text(line.batch_no),
        productionDate: day(line.production_date),
        expiryDate: day(line.expiry_date),
        note: line.note ?? null,
      };
      return withPrice
        ? {
            ...base,
            taxIncludedPrice: num(line.tax_included_price),
            taxExcludedPrice: num(line.tax_excluded_price),
            taxRate: num(line.tax_rate),
            taxAmount: num(line.tax_amount),
            taxIncludedAmount: num(line.tax_included_amount),
            amount: num(line.tax_excluded_amount),
          }
        : base;
    });

    const totals: PrintData['totals'] = { totalQty: num(row.total_qty) };
    if (withPrice) {
      totals.discountAmount = num(row.discount_amount);
      totals.taxIncludedTotal = num(row.tax_included_total);
      totals.taxExcludedTotal = num(row.tax_excluded_total);
      totals.taxTotal = num(row.tax_total);
      totals.payableTotal = num(row.payable_total);
    }

    return {
      docType: reason,
      docNo: row.doc_no,
      docDate: day(row.doc_date),
      status: row.status,
      header: {
        warehouseName: warehousesById.get(lines[0]?.warehouse_id ?? '')?.name ?? '',
        partnerName,
        contactName: text(row.contact_name),
        deliveryAddress: text(row.delivery_address),
        customerOrderNo: text(row.customer_order_no),
        projectName: projects[0]?.name ?? text(row.project_code),
        handlerName: userName(row.handler_user_id),
        takerDepartmentName: departments[0]?.title ?? '',
        takerName: userName(row.taker_user_id),
        remark: text(row.remark),
      },
      lines: printedLines,
      party: {
        name: partnerName,
        contactName: text(row.contact_name),
        phone: text(row.contact_phone),
      },
      totals,
      ...(withPrice
        ? { amountInWords: amountInWords(num(row.payable_total)) }
        : {}),
      preparedBy: { id: row.created_by_id, name: userName(row.created_by_id) },
      printedAt: shanghaiNow(),
      approval: {
        approver: '',
        approvedAt: '',
        approvalStatus: '',
        approvalFlow: '',
      },
      printCount: Number(row.print_count ?? 0),
    };
  }

  /**
   * RS-MFG-012：一张工单的打印版式。只读 workOrders.view 已覆盖的列：
   * 单头、成品摘要、锁定 BOM、销售订单号、负责人姓名与工序累计；没有工价与金额。
   */
  public async readWorkOrder(docNo: string): Promise<PrintWorkOrderData> {
    const knex = await this.knex();
    const order = await knex<WorkOrderPrintRow>('work_orders')
      .where({ doc_no: docNo })
      .first();
    if (order === undefined) throw new DocPrintRuleError('doc-not-found');
    const operations = await knex<WorkOrderPrintOperationRow>('work_order_operations')
      .where({ work_order_id: order.id })
      .orderBy('step_no', 'asc');
    const operationIds = [...new Set(operations.map((row) => String(row.operation_id)))];
    const product: WorkOrderPrintItemRef | undefined = await knex<WorkOrderPrintItemRef>('items')
      .select('code', 'name', 'spec', 'unit_code as unitCode')
      .where({ id: String(order.product_id) })
      .first<WorkOrderPrintItemRef>();
    const operationRows: WorkOrderPrintOperationRef[] = operationIds.length === 0
      ? []
      : await knex<WorkOrderPrintOperationRef>('operations')
          .select('id', 'code', 'name', 'default_work_center_id')
          .whereIn('id', operationIds);
    const workCenters: { id: string; name: string | null }[] = await knex<{
      id: string;
      name: string | null;
    }>('work_centers').select('id', 'name');
    const salesOrders: { order_no: string } | undefined =
      order.sales_order_id === null || order.sales_order_id === undefined
        ? undefined
        : await knex<{ id: string; order_no: string }>('sales_orders')
            .select('order_no')
            .where({ id: String(order.sales_order_id) })
            .first<{ order_no: string }>();
    const boms: { doc_no: string; version: string } | undefined =
      await knex<{ id: string; doc_no: string; version: string }>('boms')
        .select('doc_no', 'version')
        .where({ id: String(order.locked_bom_id) })
        .first<{ doc_no: string; version: string }>();
    const users: { name: string | null } | undefined =
      order.owner_user_id === null || order.owner_user_id === undefined
        ? undefined
        : await knex<{ id: string; name: string | null }>('user')
            .select('name')
            .where({ id: String(order.owner_user_id) })
            .first<{ name: string | null }>();
    const operationById = new Map(
      operationRows.map((row) => [String(row.id), row]),
    );
    const centerById = new Map(
      workCenters.map((row) => [String(row.id), row.name ?? '']),
    );
    return {
      docType: 'work_order',
      docNo: String(order.doc_no),
      name: order.name === null || order.name === undefined ? null : String(order.name),
      status: String(order.status),
      product: {
        code: product?.code ?? '',
        name: product?.name ?? '',
        spec: product?.spec ?? null,
        unitCode: product?.unitCode ?? '',
      },
      planQty: Number(order.plan_qty ?? 0),
      demandDate: day(order.demand_date),
      priority: order.priority === null || order.priority === undefined ? null : String(order.priority),
      ownerName: users?.name ?? '',
      salesOrderNo: salesOrders?.order_no ?? '',
      lockedBom: {
        docNo: boms?.doc_no ?? '',
        version: boms?.version ?? '',
      },
      remark: String(order.remark ?? ''),
      operations: operations.map((row, index) => {
        const operation = operationById.get(String(row.operation_id));
        return {
          seq: index + 1,
          code: operation?.code ?? '',
          name: operation?.name ?? '',
          workCenterName: centerById.get(String(operation?.default_work_center_id ?? '')) ?? '',
          planQty: Number(row.plan_qty ?? 0),
          goodQty: Number(row.good_qty ?? 0),
          badQty: Number(row.bad_qty ?? 0),
          status: String(row.status),
        };
      }),
      printedAt: shanghaiNow(),
    };
  }

  public async mark(
    docNo: string,
    reason: PrintDocReason,
    byUserId: string,
    log?: OperationLogCall,
    docType = 'docPrint',
  ): Promise<PrintMarkResult> {
    try {
      return await this.database.transaction(async (tx) => {
        const knex = await tx.client<Knex>();
        // 行锁把同一单据的并发 print-mark 串行；后一个读到前一个已提交的新计数。
        const row = await knex<DocRow>('stock_docs')
          .where({ doc_no: docNo, reason })
          .forUpdate()
          .first();
        if (row === undefined) throw new DocPrintRuleError('doc-not-found');
        const printCount = Number(row.print_count ?? 0) + 1;
        const lastPrintedAt = shanghaiNow();
        await knex('stock_docs')
          .where({ id: row.id })
          .update({ print_count: printCount, last_printed_at: lastPrintedAt, last_printed_by: byUserId });
        if (log !== undefined) {
          await recordOperation(knex, log.actor, {
            docType, docId: String(row.id), docNo,
            action: 'printMark',
            changeSummary: { changed: [
              { field: 'printCount', before: Number(row.print_count ?? 0), after: printCount },
              { field: 'lastPrintedAt', after: lastPrintedAt },
              { field: 'lastPrintedBy', changed: true },
            ] },
            requestId: log.requestId,
            whitelist: OPLOG_FIELDS,
            sensitiveFields: OPLOG_SENSITIVE,
          });
        }
        return { docNo, printCount, lastPrintedAt, lastPrintedBy: byUserId };
      });
    } catch (error) {
      if (error instanceof DocPrintRuleError) throw error;
      throw new DocPrintRuleError('mark-conflict', error instanceof Error ? error.message : undefined);
    }
  }
}

export const docPrintToken: ServiceToken<DocPrintService> =
  createServiceToken<DocPrintService>('app/doc-print');

export default class DocPrintProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.doc-print';

  public override register(): void {
    this.app.container.singleton(docPrintToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      return new DatabaseDocPrintService(database);
    });
  }
}