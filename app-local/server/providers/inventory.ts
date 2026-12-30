import type { Application } from '@nocobase/app-server/application';
import {
  databaseManagerToken,
  isUniqueConstraintViolation,
  type DatabaseConnection,
  type DatabaseManager,
  type RepositoryPolicy,
} from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';

import { recordOperation, type OperationLogInput } from '../helpers/record-operation.js';
import { approvalsServiceToken, type ApprovalRow, type ApprovalsService } from '../approvals-service.js';
import { approverResolutionServiceToken, type ApproverResolutionService } from './approver-resolution.js';
import {
  APPROVAL_COLUMN,
  approvalFieldsOf,
  approvalStatusOf,
  recordStockApprovalSubmitted,
  recordStockDocApprovalFinal,
  stockApprovalSnapshot,
  userNameOf,
  type StockApprovalFields,
  type StockDocApprovalFinalEvent,
} from './stock-approval.js';

import { legacyLinksOf, type LegacyDocLinkView } from '../legacy-doc-links.js';
import {
  IqcRuleError,
  reserveFqcInspection,
  reserveInspection,
  reserveOqcInspection,
} from './iqc.js';
import { productUnitsToken, type ProductUnitsMutations } from './product-units.js';

import { CODE_PREFIXES, codeServiceToken, type CodeService } from './codes.js';
import {
  AmountRuleError,
  computeHeaderAmounts,
  computeLineAmounts,
  type AmountLineResult,
} from './doc-amounts.js';
import { assertActiveCodes, BizDictRuleError } from './biz-dict.js';
import { docFilesToken, type DocFiles, type DocFileView } from './doc-files.js';
import { syncOrderProgress } from './order-progress.js';
import { syncOutsourcingProgress } from './outsourcing-progress.js';
import {
  anyPartnerRefs,
  partnerReasonsOfSide,
  partnerSideOfReason,
  type PartnerSide,
} from './partner-refs.js';

/** R-079 接入：路由传来的会话操作人；requestId 缺失时由服务层生成一个。 */
export interface OperationContext {
  readonly actor: { readonly actorId: string; readonly actorName: string };
  readonly requestId: string;
  readonly generatedReason?: string;
}

const OP_WHITELIST: readonly string[] = [
  'itemId', 'qty', 'batchNo', 'warehouseId', 'remark', 'status',
];
const OP_SENSITIVE: readonly string[] = [
  'handlerUserId', 'takerUserId', 'takerDepartmentId', 'supervisorUserId',
  'handlerName', 'takerName', 'contactName', 'contactPhone', 'contactEmail',
  'email', 'phone', 'mobile', 'address', 'password', 'token', 'apiKey',
  'idNumber', 'departmentId', 'jobNo',
];

async function logOperation(
  knex: Knex,
  op: OperationContext | undefined,
  input: Omit<OperationLogInput, 'requestId' | 'whitelist' | 'sensitiveFields'>,
): Promise<void> {
  if (op === undefined) return;
  await recordOperation(knex, op.actor, {
    ...input,
    requestId: op.requestId,
    ...(op.generatedReason === undefined ? {} : { reason: op.generatedReason }),
    whitelist: OP_WHITELIST,
    sensitiveFields: OP_SENSITIVE,
  });
}

interface OpLine {
  readonly itemId: string;
  readonly warehouseId?: string | null;
  readonly batchNo?: string | null;
  readonly qty: string | number;
}
function lineChanges(lines: readonly OpLine[]): { field: string; after: unknown }[] {
  return lines.flatMap((line) => [
    { field: 'itemId', after: line.itemId },
    { field: 'qty', after: line.qty },
    ...(line.warehouseId === undefined || line.warehouseId === null
      ? [] : [{ field: 'warehouseId', after: line.warehouseId }]),
    ...(line.batchNo === undefined || line.batchNo === null
      ? [] : [{ field: 'batchNo', after: line.batchNo }]),
  ]);
}

/**
 * R-020 MVP：仓库、单据、现存量与流水的读写服务。
 *
 * 过账是唯一的库存写入口：事务里先锁单据头，再逐行锁现存量行（没有就先插零行再锁），
 * 入加出减，写带过账后余额的流水，最后把单据置 posted。出库不够抛 `insufficient`，
 * 整单回滚。两个并发过账因此串行，余额不会变负。
 *
 * 单据引用的物料在 main 的 `items` 表里：`assertItemsActive()` 校验物料存在且在用，
 * 不合法抛 item-not-found / item-inactive。库存维度只存 id 字符串，不存物料快照。
 */
export type StockRuleCode =
  | 'warehouse-invalid'
  | 'warehouse-code-exists'
  | 'warehouse-not-found'
  | 'warehouse-code-immutable'
  | 'warehouse-inactive'
  | 'item-inactive'
  | 'item-not-found'
  // RS-ITM-025：服务类物品不能进任何出入库单行。
  | 'item-type-invalid'
  | 'line-invalid'
  | 'doc-invalid'
  | 'doc-reason-invalid'
  | 'doc-not-found'
  | 'doc-not-draft'
  // RS-INV-002：手填单号为空是必填缺失（422），与已有单号撞车是唯一冲突（409）。
  | 'doc-no-required'
  | 'doc-no-taken'
  | 'insufficient'
  | 'empty-update'
  | 'source-required'
  | 'source-invalid'
  | 'source-line-invalid'
  | 'source-qty-exceeds'
  | 'source-not-allowed'
  // R-119 第二片：公开建单 / 改单不得写入系统来源类型或系统来源字段。
  | 'source-system-reserved'
  | 'taker-required'
  | 'partner-mismatch'
  | 'line-price-invalid'
  | 'discount-invalid'
  | 'dict-code-invalid'
  | 'person-invalid'
  | 'receipt-no-good'
  | 'receipt-exceed-good'
  // R-119 第二片：手工新建的其他出库先审批后过账。
  | 'approval-scope-invalid'
  | 'approval-required'
  | 'approval-not-approved'
  | 'approval-rejected'
  | 'approval-pending'
  | 'approval-approved'
  | 'approval-failed';

export class StockRuleError extends Error {
  public constructor(
    readonly code: StockRuleCode,
    readonly detail?: string,
  ) {
    super(detail ?? `Stock rule violated: ${code}`);
    this.name = 'StockRuleError';
  }
}

function fail(code: StockRuleCode, detail?: string): never {
  throw new StockRuleError(code, detail);
}

interface ApprovalScopeRow {
  readonly doc_type: string;
  readonly reason: string;
  readonly stocktaking_id: string | null;
  readonly transfer_doc_id: string | null;
  readonly outsourcing_order_id: string | null;
  readonly source_type: string | null;
  readonly source_system: string | null;
}

/**
 * R-119 第二片：只管手工新建、原因为其他出库的出库单。
 * 盘点 / 调拨 / 委外 / 旧数据导入带来的 other_out 各有系统写入的来源标记，不走审批。
 * 注意：source_type 可由公开请求写入，不能当豁免依据；委外只认 outsourcing_order_id。
 */
function isManualOtherOutRow(row: ApprovalScopeRow): boolean {
  return row.doc_type === 'out' &&
    row.reason === 'other_out' &&
    (row.stocktaking_id === null || row.stocktaking_id === undefined) &&
    (row.transfer_doc_id === null || row.transfer_doc_id === undefined) &&
    (row.outsourcing_order_id === null || row.outsourcing_order_id === undefined) &&
    String(row.source_system ?? '') !== 'legacy';
}

async function assertApprovalForPost(
  knex: Knex,
  approvalRef: string | null,
): Promise<void> {
  if (approvalRef === null || approvalRef === '') fail('approval-required');
  const status = await approvalStatusOf(knex, approvalRef, true);
  if (status === 'approved') return;
  if (status === 'rejected' || status === 'returned') fail('approval-rejected');
  if (status === 'submitted' || status === 'processing') fail('approval-not-approved');
  fail('approval-required');
}

/**
 * RS-INV-002：手填单号。勾选（或缺省）时返回 null、由发号器发号并忽略传入的 docNo；
 * 显式 false 时取手工号，只校验非空（422 STOCK_DOC_NO_REQUIRED）——长度由请求 schema 挡，
 * 唯一由 stock_docs 的 uq_stock_docs_doc_no 兜底（409 STOCK_DOC_NO_TAKEN）。
 * 不做格式前缀校验（设计待确认第 1 题按建议甲）。
 */
function handDocNoOf(input: {
  readonly useSystemNumber?: boolean;
  readonly docNo?: string;
}): string | null {
  if (input.useSystemNumber !== false) return null;
  const docNo = (input.docNo ?? '').trim();
  return docNo === '' ? fail('doc-no-required') : docNo;
}

/** R-094 迁移建的部分唯一索引：一张委外单只能有一张回厂入库单。 */
const UNIQUE_OUTSOURCE_RECEIPT = 'uq_stock_docs_outsource_receipt';

/**
 * 撞上 `uq_stock_docs_outsource_receipt` 不是手填单号问题。
 *
 * #701 在 `createDoc` 里把所有唯一冲突都映射成 `doc-no-taken` 之后，委外并发点完成
 * 拿不到原始 23505 了，`OUTSOURCE_ALREADY_RECEIVED` 的映射随之失效。委外服务靠约束名
 * 识别这条冲突，所以这里必须原样抛回去。Postgres 的错误带 `constraint`，消息里也写
 * 索引名，两种都认（写法同 `routes/quality.ts` 的 `feedbackUniqueError`）。
 */
function isOutsourceReceiptConflict(error: unknown): boolean {
  if (!isUniqueConstraintViolation(error)) return false;
  let current = error as {
    constraint?: unknown;
    constraintName?: unknown;
    message?: unknown;
    cause?: unknown;
    originalError?: unknown;
  } | null;
  const visited = new Set<unknown>();
  while (current !== null && typeof current === 'object' && !visited.has(current)) {
    visited.add(current);
    const name = current.constraint ?? current.constraintName;
    const message = typeof current.message === 'string' ? current.message : '';
    if (name === UNIQUE_OUTSOURCE_RECEIPT || message.includes(UNIQUE_OUTSOURCE_RECEIPT)) {
      return true;
    }
    current = current.cause ?? current.originalError ?? null;
  }
  return false;
}

export type DocType = 'in' | 'out';
export type DocStatus = 'draft' | 'posted' | 'void';
export type DocReason =
  | 'purchase_receipt'
  | 'production_receipt'
  | 'sales_return'
  | 'other_in'
  | 'sales_issue'
  | 'internal_use'
  | 'purchase_return'
  | 'other_out';
export type SourceType =
  | 'purchase_order'
  | 'sales_order'
  // R-094：整单委外发料/回厂带来源的单据。
  | 'outsourcingOrder'
  // R-020 复刻波 3：领料出库、退料入库、完工入库的来源单据约定。
  | 'productionIssue'
  | 'materialReturn'
  | 'workOrder';
export type WarehouseStatus = 'active' | 'inactive';

/** 服务到服务调用的审批授权：端点已对库存过账动作授权，这里只补建单所需的库范围。 */
const INTERNAL_APPROVAL_POLICY: RepositoryPolicy = {
  read: true,
  create: true,
  update: true,
  delete: false,
};

/** R-119 第二片：过账闸门的调用来源。 */
export interface PostOptions {
  /** 操作人是管理员（root / unrestricted 权限集）时直通审批闸门。 */
  readonly directPost?: boolean;
  /** 系统内部冲回单（FQC 完工入库作废冲回）不经过审批闸门。 */
  readonly systemGenerated?: boolean;
}

export interface WarehouseRecord {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status: WarehouseStatus;
  readonly note: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PersonRef { readonly userId: string; readonly name: string; }
export interface PartnerRef {
  readonly id: string; readonly code: string; readonly name: string;
}
export interface DepartmentRef { readonly id: string; readonly name: string; }

export interface StockDocLineRecord {
  readonly id: string;
  readonly docId: string;
  readonly itemId: string;
  readonly warehouseId: string;
  readonly batchNo: string;
  readonly qty: number;
  readonly productionDate: string | null;
  readonly expiryDate: string | null;
  readonly note: string | null;
  /** 退料入库行指向原领料行；其它原因留空。 */
  readonly issueLineId?: string | null;
  /** R-071 条目 3：单位关系 / 基本单位数量 / 辅助单位，只记录，不参与数量与金额。 */
  readonly unitRelation: string | null;
  readonly baseQty: number | null;
  readonly auxUnit: string | null;
  readonly taxRate: number | null;
  /** 价格与金额只在持有 stockPriceView 时出现。 */
  readonly taxIncludedPrice?: number | null;
  readonly taxExcludedPrice?: number | null;
  readonly taxExcludedAmount?: number | null;
  readonly taxAmount?: number | null;
  readonly taxIncludedAmount?: number | null;
}

export interface StockDocRecord extends StockApprovalFields {
  readonly id: string;
  readonly docNo: string;
  readonly docType: DocType;
  readonly reason: DocReason;
  readonly status: DocStatus;
  readonly remark: string;
  readonly sourceType: SourceType | null;
  readonly sourceId: string | null;
  readonly sourceSystem: string | null;
  readonly sourceKey: string | null;
  readonly legacyLinks?: readonly LegacyDocLinkView[];
  readonly createdById: string;
  readonly postedAt: string | null;
  readonly postedById: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly docDate: string | null;
  readonly partnerId: string | null;
  readonly contactName: string | null;
  readonly contactPhone: string | null;
  readonly deliveryAddress: string | null;
  readonly customerOrderNo: string | null;
  readonly projectCode: string | null;
  readonly handlerUserId: string | null;
  readonly handler: PersonRef | null;
  readonly takerDepartmentId: string | null;
  readonly takerUserId: string | null;
  readonly taker: PersonRef | null;
  readonly takerDepartment: DepartmentRef | null;
  readonly partner: PartnerRef | null;
  /** R-071 条目 3：出库单表头的物流与销售方文本快照；销售员只回标识与姓名。 */
  readonly logisticsCompany: string | null;
  readonly logisticsNo: string | null;
  readonly sellerName: string | null;
  readonly salesperson: PersonRef | null;
  readonly totalQty: number | null;
  /** 价格与金额只在持有 stockPriceView 时出现。 */
  readonly discountAmount?: number;
  readonly taxIncludedTotal?: number | null;
  readonly taxExcludedTotal?: number | null;
  readonly taxTotal?: number | null;
  readonly payableTotal?: number | null;
  /** 回链列只在生成单据上出现；普通单据的响应与波 0 加片前一致。 */
  readonly stocktakingId?: string;
  readonly transferDocId?: string;
  readonly returnDocId?: string;
  /** R-022 第 8 条：列表行带该单明细涉及的仓库（去重，只有标识与名称）；详情与行上没有这个键。 */
  readonly warehouses?: readonly WarehouseRef[];
  /** R-094：委外生成的单据才带这个键；普通单据没有。 */
  readonly outsourcingOrderId?: string;
  readonly workOrderId?: string | null;
  readonly productionIssueId?: string | null;
  readonly materialReturnId?: string | null;
  /** R-070：带检验单建的入库单才带这个键；普通单据的响应与加片前一致。 */
  readonly inspectionId?: string;
  /** R-070 加片二：带 FQC 建的完工入库单才带这个键；明细不写检验列。 */
  readonly fqcInspectionId?: string;
  /** R-117：带 OQC 要求的销售出库单才带这个键；过账时按它拦放行。 */
  readonly oqcInspectionId?: string;
  readonly files?: readonly DocFileView[];
  /** R-071 条目 4：列表行由明细联物料拼出的物品概要；详情与行上没有这个键。 */
  readonly itemSummary?: readonly ItemSummary[];
  readonly lines: readonly StockDocLineRecord[];
}

/** R-071 跨域口径：列表的物品概要是四键数组，不带价格与联系方式。 */
export interface ItemSummary {
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unitCode: string;
}

export interface BalanceRecord {
  readonly itemId: string;
  readonly warehouseId: string;
  readonly batchNo: string;
  readonly qty: number;
  readonly openingCost?: number | null;
  readonly openingCostCurrency?: string | null;
}

export interface TransactionRecord {
  readonly id: string;
  readonly docId: string;
  readonly docLineId: string;
  readonly docNo: string;
  readonly itemId: string;
  readonly warehouseId: string;
  readonly batchNo: string;
  readonly qtyDelta: number;
  readonly balanceAfter: number;
  readonly at: string;
  readonly byUserId: string;
}

export interface PageQuery {
  readonly page: number;
  readonly pageSize: number;
}
export interface WarehouseListQuery extends PageQuery {
  readonly status?: WarehouseStatus;
  readonly q?: string;
}
export interface DocListQuery extends PageQuery {
  readonly docType?: DocType;
  readonly status?: DocStatus;
  readonly q?: string;
  readonly from?: string;
  readonly to?: string;
  readonly dateField?: 'docDate';
  readonly reason?: DocReason;
  readonly partnerId?: string;
  readonly customerId?: string;
  readonly supplierId?: string;
  readonly projectCode?: string;
  readonly handlerUserId?: string;
  readonly takerDepartmentId?: string;
  readonly stocktakingId?: string;
  readonly transferDocId?: string;
  readonly returnDocId?: string;
  /** R-071 条目 4：按明细所在的仓库 / 物料筛单据（有任一行相符即命中）。 */
  readonly warehouseId?: string;
  readonly itemId?: string;
  /** R-021 条目 11：按来源单反查入库单（订单详情的台账页签）；两个参数各自独立。 */
  readonly sourceType?: SourceType;
  readonly sourceId?: string;
  /** RS-SAL-022：销售订单详情的出库页签按来源销售单反查。 */
  readonly salesOrderId?: string;
}
export interface BalanceListQuery extends PageQuery {
  readonly itemId?: string;
  readonly warehouseId?: string;
  readonly q?: string;
  // RS-INV-028：批次号的显式精确筛选，与 q 的包含搜索并存。
  readonly batchNo?: string;
}
export interface TransactionListQuery extends PageQuery {
  readonly itemId?: string;
  readonly warehouseId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly batchNo?: string;
}
export interface Page<T> {
  readonly items: readonly T[];
  readonly total: number;
}

export interface CreateWarehouseInput {
  readonly code: string;
  readonly name: string;
  readonly status?: WarehouseStatus;
  readonly note?: string;
}
export interface UpdateWarehouseInput {
  readonly name?: string;
  readonly status?: WarehouseStatus;
  readonly note?: string;
}
export interface StockLineInput {
  readonly itemId: string;
  readonly warehouseId: string;
  readonly batchNo?: string;
  readonly qty: number;
  /** R-071 条目 3：录单时的人工记录，不参与数量与金额。 */
  readonly unitRelation?: string | null;
  readonly baseQty?: number | null;
  readonly auxUnit?: string | null;
  readonly taxIncludedPrice?: number | null;
  readonly taxExcludedPrice?: number | null;
  readonly taxRate?: number | null;
  /** R-070：带检验单建采购入库时指到检验明细行；普通入库不传。 */
  readonly inspectionLineId?: string;
  /** R-070 加片二：带 FQC 建完工入库时指到检验明细行；不写库，仅用于校验。 */
  readonly fqcInspectionLineId?: string;
  readonly productionDate?: string | null;
  readonly expiryDate?: string | null;
  readonly note?: string | null;
  /** R-020 复刻波 3：退料入库行回指原领料行；不是请求体里的公开键。 */
  readonly issueLineId?: string | null;
}
interface DocExtraInput {
  readonly docDate?: string | null;
  readonly partnerId?: string | null;
  readonly contactName?: string | null;
  readonly contactPhone?: string | null;
  readonly deliveryAddress?: string | null;
  readonly customerOrderNo?: string | null;
  readonly projectCode?: string | null;
  readonly handlerUserId?: string | null;
  readonly takerDepartmentId?: string | null;
  readonly takerUserId?: string | null;
  /** R-071 条目 3：出库单表头的物流与销售方文本快照；销售员必须是在职员工。 */
  readonly logisticsCompany?: string | null;
  readonly logisticsNo?: string | null;
  readonly sellerName?: string | null;
  readonly salespersonUserId?: string | null;
  readonly discountAmount?: number;
  readonly fileIds?: readonly string[];
  readonly stocktakingId?: string;
  readonly transferDocId?: string;
  readonly returnDocId?: string;
  /** R-094：委外服务建单时写入；普通单据不带这个键。 */
  readonly outsourcingOrderId?: string;
  /** R-070：只在带该可选键建单时写入，普通入库没有这个键。 */
  readonly inspectionId?: string;
  /** R-070 加片二：只在带该可选键建完工入库单时写入，不带时行为逐字节不变。 */
  readonly fqcInspectionId?: string;
  /** R-117：只在带该可选键建销售出库单时写入，不带时行为逐字节不变。 */
  readonly oqcInspectionId?: string;
  /** 完工入库挂的工单：R-020 复刻波 3 用它锁定入库上限并写进 stock_docs.work_order_id；
   *  R-092 扫单台码时与 productUnitCodes 一起带。领料/退料单由各自服务内部写入另两列。 */
  readonly workOrderId?: string;
  /** R-092：只在完工入库带这个键时绑定单台码；不写库存表的新列。 */
  readonly productUnitCodes?: readonly string[];
  // RS-INV-002：勾选（或缺省）时服务端发号、忽略传入的 docNo；只有显式 false 才用手工单号。
  readonly useSystemNumber?: boolean;
  readonly docNo?: string;
  readonly productionIssueId?: string;
  readonly materialReturnId?: string;
}
export interface CreateDocInput extends DocExtraInput {
  readonly docType: DocType;
  readonly reason: DocReason;
  readonly remark?: string;
  readonly sourceType?: SourceType;
  readonly sourceId?: string;
  /** R-119 第二片：导入工具建单时写来源标记（source_system，目前用 legacy）；普通建单不带。 */
  readonly sourceSystem?: string;
  readonly lines: readonly StockLineInput[];
}
export interface UpdateDocInput extends DocExtraInput {
  readonly remark?: string;
  readonly reason?: DocReason;
  readonly sourceType?: SourceType;
  readonly sourceId?: string;
  readonly lines: readonly StockLineInput[];
}

export interface StockReader {
  listWarehouses(query: WarehouseListQuery): Promise<Page<WarehouseRecord>>;
  detailWarehouse(id: string): Promise<WarehouseRecord | undefined>;
  listDocs(query: DocListQuery, withPrice?: boolean): Promise<Page<Omit<StockDocRecord, 'lines'>>>;
  detailDoc(id: string, withPrice?: boolean): Promise<StockDocRecord | undefined>;
  listBalances(query: BalanceListQuery, withCost?: boolean): Promise<Page<BalanceRecord>>;
  listTransactions(query: TransactionListQuery): Promise<Page<TransactionRecord>>;
}


const WAREHOUSE_WHITELIST: readonly string[] = ['code', 'name', 'status', 'note'];

async function logWarehouseOperation(
  knex: Knex,
  op: OperationContext | undefined,
  input: Omit<OperationLogInput, 'requestId' | 'whitelist' | 'sensitiveFields'>,
): Promise<void> {
  if (op === undefined) return;
  await recordOperation(knex, op.actor, {
    ...input,
    requestId: op.requestId,
    whitelist: WAREHOUSE_WHITELIST,
    sensitiveFields: [],
  });
}

export interface StockMutations {
  createWarehouse(
    input: CreateWarehouseInput,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<WarehouseRecord>;
  updateWarehouse(
    id: string,
    input: UpdateWarehouseInput,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<WarehouseRecord>;
  createDoc(
    input: CreateDocInput,
    byUserId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<StockDocRecord>;
  updateDoc(
    id: string,
    input: UpdateDocInput,
    byUserId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<StockDocRecord>;
  post(
    id: string,
    byUserId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
    /** R-117 特批：必须带原因，留痕由 recordOperation 在同一事务里守。 */
    waiver?: { readonly reason: string },
    options?: PostOptions,
  ): Promise<StockDocRecord>;
  /** R-119 第二片：手工新建的其他出库提交审批（写审批单标识并建审批单）。 */
  submitApproval(
    id: string,
    byUserId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<StockDocRecord>;
  /** R-119 第二片：审批终态在转移事务里给业务单补一条审批通过 / 驳回记录。 */
  onApprovalFinal(event: StockDocApprovalFinalEvent): Promise<void>;
  void(
    id: string,
    byUserId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
    reason?: string,
  ): Promise<StockDocRecord>;
}

const iso = (value: string | Date | null | undefined): string | null =>
  value === null || value === undefined
    ? null
    : value instanceof Date
      ? value.toISOString()
      : String(value);
const num = (value: unknown): number => Number(value);

/** pg 把 DATE 读成本地零点的 Date；用本地年月日取回 YYYY-MM-DD。 */
function dayString(value: string | Date): string {
  if (typeof value === 'string') return value.slice(0, 10);
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${value.getFullYear()}-${month}-${day}`;
}

/** 新建不传单据日期时按 Asia/Shanghai 的当天填；不依赖进程时区。 */
function today(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

/** knex 的 clone()/raw() 都回 any；在边界处显式标注形状，不让 any 流进业务代码。 */
async function countOf(base: Knex.QueryBuilder): Promise<number> {
  const row = (await base.clone().clear('select').count('* as count').first()) as
    | { count?: string | number }
    | undefined;
  return Number(row?.count ?? 0);
}

export interface WarehouseRef {
  readonly id: string;
  readonly name: string;
}

interface WarehouseRow {
  id: string;
  code: string;
  name: string;
  status: string;
  note: string;
  created_at: string | Date;
  updated_at: string | Date;
}
interface DocRow {
  id: string;
  doc_no: string;
  doc_type: string;
  reason: string;
  status: string;
  remark: string;
  source_type: string | null;
  source_id: string | null;
  source_system: string | null;
  source_key: string | null;
  created_by_id: string;
  posted_at: string | Date | null;
  posted_by_id: string | null;
  created_at: string | Date;
  updated_at: string | Date;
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
  logistics_company: string | null;
  logistics_no: string | null;
  seller_name: string | null;
  salesperson_user_id: string | null;
  discount_amount: string | number;
  total_qty: string | number | null;
  tax_included_total: string | number | null;
  tax_excluded_total: string | number | null;
  tax_total: string | number | null;
  payable_total: string | number | null;
  stocktaking_id: string | null;
  transfer_doc_id: string | null;
  return_doc_id: string | null;
  outsourcing_order_id: string | null;
  inspection_id: string | null;
  fqc_inspection_id: string | null;
  oqc_inspection_id: string | null;
  work_order_id: string | null;
  production_issue_id: string | null;
  material_return_id: string | null;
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
  issue_line_id: string | null;
  unit_relation: string | null;
  base_qty: string | number | null;
  aux_unit: string | null;
  tax_rate: string | number | null;
  tax_included_price: string | number | null;
  tax_excluded_price: string | number | null;
  tax_excluded_amount: string | number | null;
  tax_amount: string | number | null;
  tax_included_amount: string | number | null;
}
interface RefRow { id: string; name: string | null; code?: string; }
interface Refs {
  handlers: Map<string, PersonRef>;
  /** 无类型的 partnerId 按原因判侧（退货不能按 doc_type）：各侧一张，另留一张兜底。 */
  partners: {
    readonly customers: Map<string, PartnerRef>;
    readonly suppliers: Map<string, PartnerRef>;
    readonly fallback: Map<string, PartnerRef>;
  };
  departments: Map<string, DepartmentRef>;
}
interface BalanceRow {
  item_id: string;
  warehouse_id: string;
  batch_no: string;
  qty: string | number;
  opening_cost: string | number | null;
  opening_cost_currency: string | null;
}
interface TransactionRow {
  id: string;
  doc_id: string;
  doc_line_id: string;
  doc_no: string;
  item_id: string;
  warehouse_id: string;
  batch_no: string;
  qty_delta: string | number;
  balance_after: string | number;
  at: string | Date;
  by_user_id: string;
}

function warehouseView(row: WarehouseRow): WarehouseRecord {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    status: row.status as WarehouseStatus,
    note: row.note,
    createdAt: String(iso(row.created_at)),
    updatedAt: String(iso(row.updated_at)),
  };
}

const nullIfDate = (value: string | Date | null | undefined): string | null =>
  value === null || value === undefined ? null : dayString(value);
const nullableNum = (value: string | number | null | undefined): number | null =>
  value === null || value === undefined ? null : num(value);

function lineView(row: LineRow, withPrice: boolean): StockDocLineRecord {
  return {
    id: row.id,
    docId: row.doc_id,
    itemId: row.item_id,
    warehouseId: row.warehouse_id,
    batchNo: row.batch_no,
    qty: num(row.qty),
    productionDate: nullIfDate(row.production_date),
    expiryDate: nullIfDate(row.expiry_date),
    note: row.note ?? null,
    ...(row.issue_line_id === null || row.issue_line_id === undefined
      ? {}
      : { issueLineId: row.issue_line_id }),
    unitRelation: row.unit_relation ?? null,
    baseQty: nullableNum(row.base_qty),
    auxUnit: row.aux_unit ?? null,
    taxRate: nullableNum(row.tax_rate),
    ...(withPrice
      ? {
          taxIncludedPrice: nullableNum(row.tax_included_price),
          taxExcludedPrice: nullableNum(row.tax_excluded_price),
          taxExcludedAmount: nullableNum(row.tax_excluded_amount),
          taxAmount: nullableNum(row.tax_amount),
          taxIncludedAmount: nullableNum(row.tax_included_amount),
        }
      : {}),
  };
}

/** 人员只回账号标识与姓名，部门只回标识与名称，往来单位只回三列。 */
async function refsOf(knex: Knex, rows: readonly DocRow[]): Promise<Refs> {
  const ids = (pick: (row: DocRow) => string | null): string[] =>
    [...new Set(rows.map(pick).filter((id): id is string => typeof id === 'string' && id !== ''))];
  const handlerIds = [
    ...new Set([
      ...ids((row) => row.handler_user_id),
      ...ids((row) => row.taker_user_id),
      ...ids((row) => row.salesperson_user_id),
    ]),
  ];
  // R-096：往来单位列没有类型，按原因判侧（退货不能按 doc_type）：
  // 采购入库 / 采购退货 / 委外回厂入库（other_in）/ 委外领料出库（other_out）→ 供应商；
  // 销售出库 / 销售退货 → 客户。没有对方的原因（生产入库 / 内部领用）若旧数据带了
  // partnerId，兜底先查客户再查供应商。
  const partnerIds = (side: PartnerSide | 'fallback'): string[] =>
    ids((row) => {
      const rowSide = partnerSideOfReason(row.reason);
      if (side === 'fallback') return rowSide === null ? row.partner_id : null;
      return rowSide === side ? row.partner_id : null;
    });
  const customerPartnerIds = partnerIds('customers');
  const supplierPartnerIds = partnerIds('suppliers');
  const fallbackPartnerIds = partnerIds('fallback');
  const departmentIds = ids((row) => row.taker_department_id);
  const [users, customerPartners, supplierPartners, fallbackPartners, departments] = await Promise.all([
    handlerIds.length === 0
      ? []
      : knex<RefRow>('user').select('id', 'name').whereIn('id', handlerIds),
    customerPartnerIds.length === 0
      ? new Map<string, { id: string; code: string; name: string }>()
      : anyPartnerRefs(knex, customerPartnerIds, 'customers'),
    supplierPartnerIds.length === 0
      ? new Map<string, { id: string; code: string; name: string }>()
      : anyPartnerRefs(knex, supplierPartnerIds, 'suppliers'),
    fallbackPartnerIds.length === 0
      ? new Map<string, { id: string; code: string; name: string }>()
      : anyPartnerRefs(knex, fallbackPartnerIds, 'customers'),
    departmentIds.length === 0
      ? []
      : knex<{ id: string; title: string }>('departments').select('id', 'title').whereIn('id', departmentIds),
  ]);
  const handlerMap = new Map(users.map((row) => [row.id, { userId: row.id, name: row.name ?? row.id }]));
  for (const id of handlerIds) {
    if (!handlerMap.has(id)) handlerMap.set(id, { userId: id, name: id });
  }
  const partnerMap = (
    rows: Map<string, { id: string; code: string; name: string }>,
  ): Map<string, PartnerRef> =>
    new Map([...rows].map(([id, row]) => [id, { id: row.id, code: row.code, name: row.name ?? '' }] as const));
  return {
    handlers: handlerMap,
    partners: {
      customers: partnerMap(customerPartners),
      suppliers: partnerMap(supplierPartners),
      fallback: partnerMap(fallbackPartners),
    },
    departments: new Map(departments.map((row) => [row.id, { id: row.id, name: row.title }])),
  };
}

function docView(
  row: DocRow,
  lines: readonly LineRow[],
  refs: Refs,
  withPrice: boolean,
): StockDocRecord {
  return {
    id: row.id,
    docNo: row.doc_no,
    docType: row.doc_type as DocType,
    reason: row.reason as DocReason,
    status: row.status as DocStatus,
    remark: row.remark,
    sourceType: row.source_type as SourceType | null,
    sourceId: row.source_id,
    sourceSystem: row.source_system ?? null,
    sourceKey: row.source_key ?? null,
    createdById: row.created_by_id,
    postedAt: iso(row.posted_at),
    postedById: row.posted_by_id,
    createdAt: String(iso(row.created_at)),
    updatedAt: String(iso(row.updated_at)),
    docDate: nullIfDate(row.doc_date),
    partnerId: row.partner_id,
    contactName: row.contact_name,
    contactPhone: row.contact_phone,
    deliveryAddress: row.delivery_address,
    customerOrderNo: row.customer_order_no,
    projectCode: row.project_code,
    handlerUserId: row.handler_user_id,
    handler: refs.handlers.get(row.handler_user_id ?? '') ?? null,
    takerDepartmentId: row.taker_department_id,
    takerUserId: row.taker_user_id,
    taker: refs.handlers.get(row.taker_user_id ?? '') ?? null,
    takerDepartment: refs.departments.get(row.taker_department_id ?? '') ?? null,
    partner: (() => {
      const side = partnerSideOfReason(row.reason);
      const map = side === null ? refs.partners.fallback : refs.partners[side];
      return map.get(row.partner_id ?? '') ?? null;
    })(),
    logisticsCompany: row.logistics_company ?? null,
    logisticsNo: row.logistics_no ?? null,
    sellerName: row.seller_name ?? null,
    salesperson: refs.handlers.get(row.salesperson_user_id ?? '') ?? null,
    totalQty: nullableNum(row.total_qty),
    ...(row.stocktaking_id === null ? {} : { stocktakingId: row.stocktaking_id }),
    ...(row.transfer_doc_id === null ? {} : { transferDocId: row.transfer_doc_id }),
    ...(row.return_doc_id === null ? {} : { returnDocId: row.return_doc_id }),
    ...(row.outsourcing_order_id === null || row.outsourcing_order_id === undefined
      ? {}
      : { outsourcingOrderId: row.outsourcing_order_id }),
    ...(row.inspection_id === null || row.inspection_id === undefined
      ? {}
      : { inspectionId: row.inspection_id }),
    ...(row.fqc_inspection_id === null || row.fqc_inspection_id === undefined
      ? {}
      : { fqcInspectionId: row.fqc_inspection_id }),
    ...(row.oqc_inspection_id === null || row.oqc_inspection_id === undefined
      ? {}
      : { oqcInspectionId: row.oqc_inspection_id }),
    ...(row.work_order_id === null || row.work_order_id === undefined
      ? {}
      : { workOrderId: row.work_order_id }),
    ...(row.production_issue_id === null || row.production_issue_id === undefined
      ? {}
      : { productionIssueId: row.production_issue_id }),
    ...(row.material_return_id === null || row.material_return_id === undefined
      ? {}
      : { materialReturnId: row.material_return_id }),
    ...(withPrice
      ? {
          discountAmount: num(row.discount_amount ?? 0),
          taxIncludedTotal: nullableNum(row.tax_included_total),
          taxExcludedTotal: nullableNum(row.tax_excluded_total),
          taxTotal: nullableNum(row.tax_total),
          payableTotal: nullableNum(row.payable_total),
        }
      : {}),
    lines: lines.map((line) => lineView(line, withPrice)),
  };
}

/** 列表行不带明细：详情才带。两处视图不共用，免得列表无意间把明细也带出来。 */
/** 列表行上的仓库：该单明细涉及的仓库，去重，按标识排序；只回标识与名称。 */
async function warehousesOf(
  knex: Knex, rows: readonly DocRow[],
): Promise<Map<string, WarehouseRef[]>> {
  const byDoc = new Map<string, WarehouseRef[]>();
  if (rows.length === 0) return byDoc;
  const lines = await knex<{ doc_id: string; warehouse_id: string }>('stock_doc_lines')
    .select('doc_id', 'warehouse_id')
    .whereIn('doc_id', rows.map((row) => row.id))
    .distinct()
    .orderBy('warehouse_id', 'asc');
  const warehouseIds = [...new Set(lines.map((line) => line.warehouse_id))];
  const named = warehouseIds.length === 0
    ? []
    : await knex<{ id: string; name: string }>('warehouses').select('id', 'name').whereIn('id', warehouseIds);
  const nameOf = new Map(named.map((row) => [row.id, row.name]));
  for (const line of lines) {
    const list = byDoc.get(line.doc_id) ?? [];
    if (!list.some((one) => one.id === line.warehouse_id)) {
      list.push({ id: line.warehouse_id, name: nameOf.get(line.warehouse_id) ?? '' });
    }
    byDoc.set(line.doc_id, list);
  }
  return byDoc;
}

interface ItemSummaryRow {
  id: string;
  code: string;
  name: string;
  spec: string | null;
  unit_code: string;
}

/**
 * R-071 条目 4：列表行的物品概要，由明细行联 `items` 拼出（只读，不落库）。
 * 四键数组，按物料编码排序、同一物料在单内只出现一次；不带价格。
 */
async function itemSummariesOf(
  knex: Knex, rows: readonly DocRow[],
): Promise<Map<string, ItemSummary[]>> {
  const byDoc = new Map<string, ItemSummary[]>();
  if (rows.length === 0) return byDoc;
  const lines = await knex<{ doc_id: string; item_id: string }>('stock_doc_lines')
    .select('doc_id', 'item_id')
    .whereIn('doc_id', rows.map((row) => row.id))
    .distinct();
  const itemIds = [...new Set(lines.map((line) => line.item_id))];
  const items = itemIds.length === 0
    ? []
    : await knex<ItemSummaryRow>('items')
      .select('id', 'code', 'name', 'spec', 'unit_code')
      .whereIn('id', itemIds)
      .orderBy('code', 'asc');
  const idsByDoc = new Map<string, Set<string>>();
  for (const line of lines) {
    const set = idsByDoc.get(line.doc_id) ?? new Set<string>();
    set.add(line.item_id);
    idsByDoc.set(line.doc_id, set);
  }
  for (const row of rows) {
    const ids = idsByDoc.get(row.id);
    if (ids === undefined) {
      byDoc.set(row.id, []);
      continue;
    }
    byDoc.set(row.id, items
      .filter((item) => ids.has(item.id))
      .map((item) => ({
        code: item.code,
        name: item.name,
        spec: item.spec,
        unitCode: item.unit_code,
      })));
  }
  return byDoc;
}

function docSummaryView(row: DocRow, refs: Refs, withPrice: boolean): Omit<StockDocRecord, 'lines'> {
  const { lines: _lines, ...summary } = docView(row, [], refs, withPrice);
  return summary;
}

function balanceView(row: BalanceRow, withCost: boolean): BalanceRecord {
  return {
    itemId: row.item_id,
    warehouseId: row.warehouse_id,
    batchNo: row.batch_no,
    qty: num(row.qty),
    ...(withCost
      ? {
          openingCost: row.opening_cost === null || row.opening_cost === undefined ? null : num(row.opening_cost),
          openingCostCurrency: row.opening_cost_currency ?? null,
        }
      : {}),
  };
}

function transactionView(row: TransactionRow): TransactionRecord {
  return {
    id: row.id,
    docId: row.doc_id,
    docLineId: row.doc_line_id,
    docNo: row.doc_no,
    itemId: row.item_id,
    warehouseId: row.warehouse_id,
    batchNo: row.batch_no,
    qtyDelta: num(row.qty_delta),
    balanceAfter: num(row.balance_after),
    at: String(iso(row.at)),
    byUserId: row.by_user_id,
  };
}

const WAREHOUSE_CODE = /^[A-Z0-9][A-Z0-9_-]{0,31}$/u;
const DOC_TYPES = ['in', 'out'] as const;
const REASONS = [
  'purchase_receipt', 'production_receipt', 'sales_return', 'other_in',
  'sales_issue', 'internal_use', 'purchase_return', 'other_out',
] as const;
const SOURCE_TYPES = [
  'purchase_order', 'sales_order', 'outsourcingOrder', 'productionIssue', 'materialReturn', 'workOrder',
] as const;
const WAREHOUSE_STATUSES = ['active', 'inactive'] as const;
const IN_REASONS: readonly DocReason[] = [
  'purchase_receipt', 'production_receipt', 'sales_return', 'other_in',
];
const OUT_REASONS: readonly DocReason[] = [
  'sales_issue', 'internal_use', 'purchase_return', 'other_out',
];
// R-094 与 R-020 复刻波 3（集成分支取并集）：这些原因才允许带来源；不带来源的单据行为逐字节不变。
const SOURCE_ALLOWED: readonly DocReason[] = [
  'purchase_receipt', 'sales_issue', 'other_out', 'other_in', 'internal_use', 'production_receipt',
];

function validateWarehouseCode(input: string): string {
  const code = input.trim();
  if (!WAREHOUSE_CODE.test(code)) return fail('warehouse-invalid', 'code');
  return code;
}
function validateWarehouseName(input: string): string {
  const name = input.trim();
  if (name.length < 1 || name.length > 128) return fail('warehouse-invalid', 'name');
  return name;
}
function validateWarehouseStatus(input: string | undefined): WarehouseStatus {
  const status = input ?? 'active';
  if (!WAREHOUSE_STATUSES.includes(status as WarehouseStatus)) {
    return fail('warehouse-invalid', 'status');
  }
  return status as WarehouseStatus;
}
function validateNote(input: string | undefined): string {
  const note = input ?? '';
  if (note.length > 500) return fail('warehouse-invalid', 'note');
  return note;
}

function validateDoc(input: CreateDocInput | UpdateDocInput, docType?: DocType): void {
  if (docType !== undefined && !DOC_TYPES.includes(docType)) {
    return fail('doc-invalid', 'docType');
  }
  const reason = input.reason;
  if (reason !== undefined && !REASONS.includes(reason)) {
    return fail('doc-invalid', 'reason');
  }
  if (docType !== undefined && reason !== undefined) {
    const allowed = docType === 'in' ? IN_REASONS : OUT_REASONS;
    if (!allowed.includes(reason)) return fail('doc-reason-invalid');
  }
  const hasSourceType = input.sourceType !== undefined;
  const hasSourceId = input.sourceId !== undefined;
  if (hasSourceType !== hasSourceId) return fail('doc-invalid', 'source');
  if (hasSourceType && !SOURCE_TYPES.includes(input.sourceType)) {
    return fail('doc-invalid', 'sourceType');
  }
  if (input.remark !== undefined && input.remark.length > 1000) {
    return fail('doc-invalid', 'remark');
  }
  validateLines(input.lines);
}

function validateLines(lines: readonly StockLineInput[]): void {
  if (lines.length === 0) return fail('line-invalid', 'empty');
  for (const line of lines) {
    if (
      typeof line.itemId !== 'string' ||
      line.itemId.trim() === '' ||
      typeof line.warehouseId !== 'string' ||
      line.warehouseId.trim() === '' ||
      typeof line.qty !== 'number' ||
      !Number.isFinite(line.qty) ||
      line.qty <= 0 ||
      (line.batchNo ?? '').length > 64 ||
      (line.note ?? '').length > 500 ||
      (line.unitRelation ?? '').length > 32 ||
      (line.auxUnit ?? '').length > 32 ||
      (line.baseQty !== undefined && line.baseQty !== null &&
        !Number.isFinite(line.baseQty))
    ) {
      return fail('line-invalid');
    }
    if (
      line.productionDate !== undefined && line.productionDate !== null &&
      line.expiryDate !== undefined && line.expiryDate !== null &&
      line.expiryDate < line.productionDate
    ) {
      return fail('line-invalid', 'expiry-before-production');
    }
  }
}

function amountError(error: unknown): never {
  if (error instanceof AmountRuleError) fail(error.code, error.detail);
  throw error;
}

function computedAmounts(lines: readonly StockLineInput[]): readonly AmountLineResult[] {
  try {
    return lines.map((line) => computeLineAmounts({
      qty: line.qty,
      price: line.taxIncludedPrice,
      taxExcludedPrice: line.taxExcludedPrice,
      taxRate: line.taxRate,
    }));
  } catch (error) {
    return amountError(error);
  }
}

function headerTotals(lines: readonly AmountLineResult[], discount: number) {
  try {
    return computeHeaderAmounts(lines, discount);
  } catch (error) {
    return amountError(error);
  }
}

async function assertStockDicts(tx: DatabaseConnection, projectCode?: string | null): Promise<void> {
  if (!projectCode) return;
  try {
    await assertActiveCodes(tx, 'project', [projectCode]);
  } catch (error) {
    if (error instanceof BizDictRuleError) fail('dict-code-invalid', error.code);
    throw error;
  }
}

async function requireActivePerson(knex: Knex, userId: string): Promise<void> {
  const row = await knex<{ user_id: string; status: string }>('employees')
    .select('user_id', 'status').where({ user_id: userId }).first();
  if (row === undefined || row.status !== 'active') fail('person-invalid', userId);
}

/** 缺省经办人：登录人是在职员工才填，否则留空，不写一个后面过不了校验的值。 */
async function isActivePerson(knex: Knex, userId: string): Promise<boolean> {
  const row = await knex<{ user_id: string; status: string }>('employees')
    .select('user_id').where({ user_id: userId, status: 'active' }).first();
  return row !== undefined;
}

async function requireDepartment(knex: Knex, departmentId: string): Promise<void> {
  const row = await knex<{ id: string; active: boolean }>('departments')
    .select('id', 'active').where({ id: departmentId }).first();
  if (row === undefined || row.active !== true) fail('person-invalid', departmentId);
}

/** 对方与原因必须相合；内部领用与生产入库不允许带往来单位。 */
async function assertPartnerReason(
  knex: Knex,
  reason: DocReason,
  partnerId?: string | null,
): Promise<void> {
  if (partnerId === undefined || partnerId === null) return;
  // R-096：有没有某一侧，就是 id 在不在那张档案表里。
  const [supplierRow, customerRow] = await Promise.all([
    knex<{ id: string }>('suppliers').select('id').where({ id: partnerId }).first(),
    knex<{ id: string }>('customers').select('id').where({ id: partnerId }).first(),
  ]);
  const supplier = ['purchase_receipt', 'purchase_return'].includes(reason);
  const customer = ['sales_issue', 'sales_return'].includes(reason);
  const forbidden = ['production_receipt', 'internal_use'].includes(reason);
  if (supplierRow === undefined && customerRow === undefined) {
    return fail('partner-mismatch', partnerId);
  }
  if (forbidden || (supplier && supplierRow === undefined) ||
      (customer && customerRow === undefined)) {
    return fail('partner-mismatch', partnerId);
  }
}

/** R2：带来源的单据，行必须在来源订单里，累计数量不超过订单剩余。 */
async function assertSourceRules(
  knex: Knex,
  input: CreateDocInput | UpdateDocInput,
  excludeDocId?: string,
): Promise<void> {
  if (input.sourceType !== undefined && input.reason !== undefined) {
    // R-020 复刻波 3：三种生产来源各只允许自己的原因；订单来源仍只配原来的两种原因，
    // 不带来源的既有单据逐字段不变。
    if (input.sourceType === 'purchase_order' || input.sourceType === 'sales_order') {
      if (['purchase_receipt', 'sales_issue'].includes(input.reason) === false) {
        return fail('source-not-allowed', input.reason);
      }
    } else if (
      input.sourceType === 'productionIssue' &&
      !['internal_use', 'other_in'].includes(input.reason)
    ) {
      return fail('source-not-allowed', input.reason);
    } else if (input.sourceType === 'materialReturn' && input.reason !== 'other_in') {
      return fail('source-not-allowed', input.reason);
    } else if (input.sourceType === 'workOrder' && input.reason !== 'production_receipt') {
      return fail('source-not-allowed', input.reason);
    } else if (!SOURCE_ALLOWED.includes(input.reason)) {
      return fail('source-not-allowed', input.reason);
    }
  }
  // R-094：委外单据的按行累计上限在过账事务里由委外服务检查（OUTSOURCE_ISSUE_EXCEED /
  // OUTSOURCE_RECEIPT_EXCEED），这里不按订单来源重算，否则会把委外单误当销售订单查。
  if (input.sourceType === 'outsourcingOrder') return;
  if (input.sourceType === undefined || input.sourceId === undefined) return;
  // R-020 复刻波 3：生产来源的单据数量上限由领料/退料/完工服务在自己的事务里校验，
  // 这里只确认来源单据存在且未作废，不借用订单行的数量口径。
  if (
    input.sourceType === 'productionIssue' ||
    input.sourceType === 'materialReturn' ||
    input.sourceType === 'workOrder'
  ) {
    const table = input.sourceType === 'productionIssue'
      ? 'production_issue_docs'
      : input.sourceType === 'materialReturn'
        ? 'material_return_docs'
        : 'work_orders';
    const source = await knex<{ id: string; status: string }>(table)
      .select('id', 'status').where({ id: input.sourceId }).first();
    if (source === undefined || source.status === 'void') return fail('source-invalid', input.sourceId);
    return;
  }
  const config = input.sourceType === 'purchase_order'
    ? { header: 'purchase_orders', lines: 'purchase_order_lines' }
    : { header: 'sales_orders', lines: 'sales_order_lines' };
  const header = await knex<{ id: string; status: string }>(config.header)
    .select('id', 'status').where({ id: input.sourceId }).first();
  if (header === undefined || header.status === 'cancelled') return fail('source-invalid', input.sourceId);
  const orderLines = await knex<{ item_id: string; order_id: string; qty: string | number }>(config.lines)
    .select('item_id', 'qty').where({ order_id: input.sourceId });
  // R-068 冻结日：迁入订单允许同一物料多行；订购量必须与订单侧按剩余量汇总同口径，
  // 逐行累加。用 Map 直接覆盖只留最后一行时，全量生成会把两行相加后误判超量。
  const ordered = new Map<string, number>();
  for (const line of orderLines) {
    ordered.set(line.item_id, (ordered.get(line.item_id) ?? 0) + num(line.qty));
  }
  const issuedRows = await knex.raw<{ rows?: readonly { item_id: string; qty: string | number }[] }>(
    `select l.item_id, sum(l.qty) as qty
       from stock_doc_lines l join stock_docs d on d.id = l.doc_id
      where d.source_type = ? and d.source_id = ? and d.status <> 'void' and d.id <> ?
      group by l.item_id`,
    [input.sourceType, input.sourceId, excludeDocId ?? ''],
  );
  const issued = new Map((issuedRows.rows ?? []).map((row) => [row.item_id, num(row.qty)]));
  const wanted = new Map<string, number>();
  for (const line of input.lines) {
    if (!ordered.has(line.itemId)) return fail('source-line-invalid', line.itemId);
    wanted.set(line.itemId, (wanted.get(line.itemId) ?? 0) + line.qty);
  }
  for (const [itemId, qty] of wanted) {
    if (qty > Math.max(0, (ordered.get(itemId) ?? 0) - (issued.get(itemId) ?? 0))) {
      return fail('source-qty-exceeds', itemId);
    }
  }
}

interface SourcePriceRow {
  readonly item_id: string;
  readonly order_id: string;
  readonly price: string | number | null;
  readonly tax_rate: string | number | null;
  readonly tax_excluded_price: string | number | null;
}

/**
 * R-020 验收标准 5：从订单生成的草稿要带入订单行的价格。
 * 出入库表单选行只带 sourceId 与行的 itemId/qty，单价、税率界面没填时省略键或发 null；
 * 服务端把缺键与 null 都当「没给」，按源单行补齐并覆盖价格三键，让两条建单路径产生的行逐字段一致。
 * 任一单价已经给了（订单详情生成路径已算好的价格、手工填价）原样保留。匹配键用 itemId，
 * 与 assertSourceRules 的来源校验同一口径；订单本身不许重复物料。价格从库里读、客户端改不了，
 * 窄读端点仍不带价格；单据读的价格裁剪仍走 stockPriceView。
 */
async function pricedLinesFromSource(
  knex: Knex,
  input: CreateDocInput,
): Promise<readonly StockLineInput[]> {
  if (
    (input.sourceType !== 'purchase_order' && input.sourceType !== 'sales_order') ||
    input.sourceId === undefined
  ) return input.lines;
  const table = input.sourceType === 'purchase_order'
    ? 'purchase_order_lines'
    : 'sales_order_lines';
  const rows = await knex<SourcePriceRow>(table)
    .select('item_id', 'price', 'tax_rate', 'tax_excluded_price')
    .where({ order_id: input.sourceId });
  const byItem = new Map(rows.map((row) => [row.item_id, row]));
  const given = (value: unknown): boolean => value !== undefined && value !== null;
  return input.lines.map((line) => {
    const source = byItem.get(line.itemId);
    // 表单选行的形状：两个单价都没给（缺键或 null）。任一单价已经给了或不是订单来源不碰。
    if (source === undefined || given(line.taxIncludedPrice) || given(line.taxExcludedPrice))
      return line;
    const hasPrice = source.price !== null && source.price !== undefined;
    const hasTaxRate = source.tax_rate !== null && source.tax_rate !== undefined;
    return {
      ...line,
      taxIncludedPrice: hasPrice ? num(source.price) : null,
      taxRate: hasTaxRate ? num(source.tax_rate) : null,
      // 没税率时不带未税单价，否则金额算法会按 line-price-invalid 拒掉整单。
      taxExcludedPrice: hasTaxRate && source.tax_excluded_price !== null &&
        source.tax_excluded_price !== undefined
        ? num(source.tax_excluded_price)
        : undefined,
    };
  });
}

/**
 * R-020 复刻波 3：完工入库只对末道工序（stepNo 最大）的累计良品负责，
 * 已经入库的数量按已过账的 production_receipt 单据求和；不把各工序良品相加。
 * `lock` 为真时先锁工单行，两个会话同时入库按库里最新累计串行判定。
 */
async function assertReceiptQty(
  knex: Knex,
  workOrderId: string,
  qty: number,
  excludeDocId?: string,
  lock = false,
): Promise<void> {
  if (lock) {
    await knex.raw('select id from work_orders where id = ? for update', [workOrderId]);
  }
  const operations = await knex<{ step_no: number; good_qty: string | number }>(
    'work_order_operations',
  ).select('step_no', 'good_qty').where('work_order_id', workOrderId);
  if (operations.length === 0) return fail('receipt-no-good', workOrderId);
  const lastStep = Math.max(...operations.map((row) => Number(row.step_no)));
  const good = operations
    .filter((row) => Number(row.step_no) === lastStep)
    .reduce((sum, row) => sum + num(row.good_qty), 0);
  if (!(good > 0)) return fail('receipt-no-good', workOrderId);
  const received = await knex.raw<{ rows?: readonly { qty: string | number }[] }>(
    `select coalesce(sum(l.qty), 0) as qty
       from stock_doc_lines l join stock_docs d on d.id = l.doc_id
      where d.work_order_id = ? and d.reason = 'production_receipt'
        and d.status = 'posted' and d.id <> ?`,
    [workOrderId, excludeDocId ?? ''],
  );
  const remaining = good - num(received.rows?.[0]?.qty ?? 0);
  if (qty > remaining) return fail('receipt-exceed-good', workOrderId);
}

/**
 * 物料在 main 的 `items` 表里：单据行引用的物料必须存在且在用。
 * 规则码与物料服务保持一致（item-not-found / item-inactive），端点映射成
 * ITEM_NOT_FOUND / ITEM_INACTIVE。
 */
async function assertItemsActive(
  knex: Knex,
  itemIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) return;
  const rows = await knex<{ id: string; status: string; item_type: string }>('items')
    .select('id', 'status', 'item_type')
    .whereIn('id', ids);
  const found = new Map(rows.map((row) => [row.id, row]));
  for (const id of ids) {
    const row = found.get(id);
    if (row === undefined) return fail('item-not-found', id);
    if (row.status !== 'active') return fail('item-inactive', id);
    if (row.item_type === 'service') return fail('item-type-invalid', id);
  }
}

export class DatabaseStockReader implements StockReader {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly docFiles: DocFiles,
  ) {}

  private async knex(): Promise<Knex> {
    return await this.database.connection().client<Knex>();
  }

  public async listWarehouses(query: WarehouseListQuery): Promise<Page<WarehouseRecord>> {
    const knex = await this.knex();
    const where: Record<string, unknown> = {};
    if (query.status !== undefined) where.status = query.status;
    const rows = (await knex<WarehouseRow>('warehouses')
      .where(where)
      .modify((builder) => {
        if (query.q !== undefined && query.q !== '') {
          void builder.where((inner) => {
            inner
              .whereILike('code', `%${query.q}%`)
              .orWhereILike('name', `%${query.q}%`);
          });
        }
      })
      .orderBy('code', 'asc')) as WarehouseRow[];
    const total = rows.length;
    const start = (query.page - 1) * query.pageSize;
    return {
      items: rows.slice(start, start + query.pageSize).map(warehouseView),
      total,
    };
  }

  public async detailWarehouse(id: string): Promise<WarehouseRecord | undefined> {
    const knex = await this.knex();
    const row = await knex<WarehouseRow>('warehouses').where({ id }).first();
    return row === undefined ? undefined : warehouseView(row);
  }

  public async listDocs(
    query: DocListQuery,
    withPrice = false,
  ): Promise<Page<Omit<StockDocRecord, 'lines'>>> {
    const knex = await this.knex();
    const base = knex<DocRow>('stock_docs').modify((builder) => {
      if (query.docType !== undefined) void builder.where('doc_type', query.docType);
      if (query.status !== undefined) void builder.where('status', query.status);
      if (query.q !== undefined && query.q !== '') {
        void builder.where((inner) => {
          inner
            .whereILike('doc_no', `%${query.q}%`)
            .orWhereILike('remark', `%${query.q}%`);
        });
      }
      const dateColumn = query.dateField === 'docDate' ? 'doc_date' : 'created_at';
      if (query.from !== undefined) void builder.where(dateColumn, '>=', query.from);
      if (query.to !== undefined) void builder.where(dateColumn, '<=', query.to);
      if (query.reason !== undefined) void builder.where('reason', query.reason);
      if (query.partnerId !== undefined) void builder.where('partner_id', query.partnerId);
      // R-096 第二片：没有类型的引用按原因判侧（与 refsOf 同口径，退货不能按 doc_type）。
      // reason 集合只从 partnerReasonsOfSide 取，不在端点上另写一份列表。
      if (query.customerId !== undefined) {
        void builder
          .where('partner_id', query.customerId)
          .whereIn('reason', partnerReasonsOfSide('customers'));
      }
      if (query.supplierId !== undefined) {
        void builder
          .where('partner_id', query.supplierId)
          .whereIn('reason', partnerReasonsOfSide('suppliers'));
      }
      if (query.projectCode !== undefined) void builder.where('project_code', query.projectCode);
      if (query.handlerUserId !== undefined) void builder.where('handler_user_id', query.handlerUserId);
      if (query.takerDepartmentId !== undefined) void builder.where('taker_department_id', query.takerDepartmentId);
      if (query.stocktakingId !== undefined) void builder.where('stocktaking_id', query.stocktakingId);
      if (query.transferDocId !== undefined) void builder.where('transfer_doc_id', query.transferDocId);
      if (query.returnDocId !== undefined) void builder.where('return_doc_id', query.returnDocId);
      // R-071 条目 4：仓库 / 物料按明细筛单据；来源单据直接比头上的两列。
      if (query.warehouseId !== undefined) {
        void builder.whereExists(
          knex('stock_doc_lines')
            .select(knex.raw('1'))
            .whereRaw('stock_doc_lines.doc_id = stock_docs.id')
            .where('stock_doc_lines.warehouse_id', query.warehouseId),
        );
      }
      if (query.itemId !== undefined) {
        void builder.whereExists(
          knex('stock_doc_lines')
            .select(knex.raw('1'))
            .whereRaw('stock_doc_lines.doc_id = stock_docs.id')
            .where('stock_doc_lines.item_id', query.itemId),
        );
      }
      // R-021 条目 11：按来源单反查（采购订单详情的入库页签）；不带时行为逐字不变。
      if (query.sourceType !== undefined) void builder.where('source_type', query.sourceType);
      if (query.sourceId !== undefined) void builder.where('source_id', query.sourceId);
      // RS-SAL-022：只给 sales_order 来源的这一张单；不带时行为逐字不变。
      if (query.salesOrderId !== undefined) {
        void builder.where({ source_type: 'sales_order', source_id: query.salesOrderId });
      }
    });
    const total = await countOf(base);
    const rows = (await base
      .clone()
      .orderBy('created_at', 'desc')
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize)) as DocRow[];
    const refs = await refsOf(knex, rows);
    const warehouses = await warehousesOf(knex, rows);
    const itemSummaries = await itemSummariesOf(knex, rows);
    return {
      items: rows.map((row) => ({
        ...docSummaryView(row, refs, withPrice),
        warehouses: warehouses.get(row.id) ?? [],
        itemSummary: itemSummaries.get(row.id) ?? [],
      })),
      total,
    };
  }

  public async detailDoc(id: string, withPrice = false): Promise<StockDocRecord | undefined> {
    const knex = await this.knex();
    const row = await knex<DocRow>('stock_docs').where({ id }).first();
    if (row === undefined) return undefined;
    const lines = await knex<LineRow>('stock_doc_lines')
      .where({ doc_id: id })
      .orderBy('id', 'asc');
    const refs = await refsOf(knex, [row]);
    const doc = {
      ...docView(row, lines, refs, withPrice),
      ...(await approvalFieldsOf(knex, id)),
    };
    const domain = row.doc_type === 'in' ? 'stock_in' : 'stock_out';
    return {
      ...doc,
      files: await this.docFiles.filesOf(knex, 'stock_doc', id),
      legacyLinks: await legacyLinksOf(knex, domain, row.source_key),
    };
  }

  public async listBalances(query: BalanceListQuery, withCost = false): Promise<Page<BalanceRecord>> {
    const knex = await this.knex();
    const base = knex<BalanceRow>('stock_balances').modify((builder) => {
      if (query.itemId !== undefined) void builder.where('item_id', query.itemId);
      if (query.warehouseId !== undefined) void builder.where('warehouse_id', query.warehouseId);
      if (query.batchNo !== undefined && query.batchNo !== '') {
        void builder.where('batch_no', query.batchNo);
      }
      if (query.q !== undefined && query.q !== '') {
        void builder.whereILike('batch_no', `%${query.q}%`);
      }
    });
    const total = await countOf(base);
    const rows = (await base
      .clone()
      .orderBy('item_id', 'asc')
      .orderBy('warehouse_id', 'asc')
      .orderBy('batch_no', 'asc')
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize)) as BalanceRow[];
    return { items: rows.map((row) => balanceView(row, withCost)), total };
  }

  public async listTransactions(query: TransactionListQuery): Promise<Page<TransactionRecord>> {
    const knex = await this.knex();
    const base = knex<TransactionRow>('stock_transactions').modify((builder) => {
      if (query.itemId !== undefined) void builder.where('item_id', query.itemId);
      if (query.warehouseId !== undefined) void builder.where('warehouse_id', query.warehouseId);
      if (query.batchNo !== undefined && query.batchNo !== '') {
        void builder.where('batch_no', query.batchNo);
      }
      if (query.from !== undefined) void builder.where('at', '>=', query.from);
      if (query.to !== undefined) void builder.where('at', '<=', query.to);
    });
    const total = await countOf(base);
    const rows = (await base
      .clone()
      .orderBy('at', 'desc')
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize)) as TransactionRow[];
    return { items: rows.map(transactionView), total };
  }
}

export class DatabaseStockMutations implements StockMutations {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly codes: CodeService,
    private readonly docFiles: DocFiles,
    private readonly productUnits: Pick<ProductUnitsMutations, 'bindReceipt' | 'assertCodesReceivable'>,
    private readonly approvals: ApprovalsService,
    private readonly approvers: ApproverResolutionService,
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

  public async createWarehouse(
    input: CreateWarehouseInput,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<WarehouseRecord> {
    return await this.inTransaction(transaction, async (tx) => {
      const code = validateWarehouseCode(input.code);
      const name = validateWarehouseName(input.name);
      const status = validateWarehouseStatus(input.status);
      const note = validateNote(input.note);
      const now = new Date();
      const id = randomUUID();
      try {
        await tx.query
          .insertInto('warehouses')
          .values({ id, code, name, status, note, createdAt: now, updatedAt: now })
          .execute();
      } catch (error) {
        if (isUniqueConstraintViolation(error)) return fail('warehouse-code-exists');
        throw error;
      }
      const knex = await this.knex(tx);
      await logWarehouseOperation(knex, op, {
        docType: 'warehouses', docId: id, action: 'create', changeSummary: { changed: [
          { field: 'code', after: code },
          { field: 'name', after: name },
          { field: 'status', after: status },
          ...(note === null ? [] : [{ field: 'note', after: note }]),
        ] },
      });
      const row = await knex<WarehouseRow>('warehouses').where({ code }).first();
      return warehouseView(row!);
    });
  }

  public async updateWarehouse(
    id: string,
    input: UpdateWarehouseInput,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<WarehouseRecord> {
    if (input.name === undefined && input.status === undefined && input.note === undefined) {
      return fail('empty-update');
    }
    if (input.name !== undefined) validateWarehouseName(input.name);
    if (input.status !== undefined) validateWarehouseStatus(input.status);
    if (input.note !== undefined) validateNote(input.note);
    return await this.inTransaction(transaction, async (tx) => {
      const knex = await this.knex(tx);
      const before = await knex<WarehouseRow>('warehouses').where({ id }).first();
      const result = await knex<WarehouseRow>('warehouses').where({ id }).update({
        ...(input.name === undefined ? {} : { name: input.name.trim() }),
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.note === undefined ? {} : { note: input.note }),
        updated_at: new Date(),
      });
      if (result === 0) return fail('warehouse-not-found');
      await logWarehouseOperation(knex, op, {
        docType: 'warehouses', docId: id, action: 'update', changeSummary: { changed: [
          ...(input.name === undefined ? []
            : [{ field: 'name', before: before?.name, after: input.name.trim() }]),
          ...(input.status === undefined ? []
            : [{ field: 'status', before: before?.status, after: input.status }]),
          ...(input.note === undefined ? []
            : [{ field: 'note', before: before?.note ?? undefined, after: input.note }]),
        ] },
      });
      const row = await knex<WarehouseRow>('warehouses').where({ id }).first();
      return warehouseView(row!);
    });
  }

  private async requireWarehouses(knex: Knex, lines: readonly StockLineInput[]): Promise<void> {
    const ids = [...new Set(lines.map((line) => line.warehouseId))];
    if (ids.length === 0) return;
    const rows = await knex<{ id: string; status: string }>('warehouses')
      .select('id', 'status')
      .whereIn('id', ids);
    const found = new Map(rows.map((row) => [row.id, row.status]));
    for (const line of lines) {
      if (!found.has(line.warehouseId)) return fail('warehouse-not-found');
      if (found.get(line.warehouseId) !== 'active') return fail('warehouse-inactive');
    }
  }

  public async createDoc(
    input: CreateDocInput,
    byUserId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<StockDocRecord> {
    validateDoc(input, input.docType);
    return await this.inTransaction(transaction, async (tx) => {
      const knex = await this.knex(tx);
      await this.requireWarehouses(knex, input.lines);
      await assertItemsActive(knex, input.lines.map((line) => line.itemId));
      await assertPartnerReason(knex, input.reason, input.partnerId);
      const workOrderId = input.workOrderId ?? null;
      // 不带 workOrderId 的普通 production_receipt 沿用既有行为；挂工单时才走本片规则。
      // 完工入库的来源单据约定固定为 workOrder，不接受请求里另带订单来源。
      const sourceType = input.reason === 'production_receipt' && workOrderId !== null
        ? 'workOrder' as SourceType
        : input.sourceType;
      const sourceId = input.reason === 'production_receipt' && workOrderId !== null
        ? workOrderId
        : input.sourceId;
      await assertSourceRules(knex, { ...input, sourceType, sourceId });
      // R-092 与 R-020 加片三的先后（波 3 集成分支合并两片时定）：带单台码的完工入库先把码的归属与状态判清楚，
      // 再判数量上限 —— 作废、跨工单、已入库的码不能被「没有良品可入」盖掉原因。两条规则本身不变。
      if (input.productUnitCodes !== undefined) {
        await this.productUnits.assertCodesReceivable(knex, {
          workOrderId: input.workOrderId ?? '',
          codes: input.productUnitCodes,
        });
      }
      if (input.reason === 'production_receipt' && workOrderId !== null) {
        await assertReceiptQty(
          knex,
          workOrderId,
          input.lines.reduce((sum, line) => sum + line.qty, 0),
        );
      }
      // R-117：OQC 回链只允许挂在销售出库草稿上；过账时才校验检验是否通过，
      // 建草稿这一步不卡，不带这个键的建单逐字节照旧。
      if (input.oqcInspectionId !== undefined &&
          (input.docType !== 'out' || input.reason !== 'sales_issue')) {
        throw new IqcRuleError('oqc-not-releasable', 'reason-or-docType');
      }
      await reserveInspection(knex, {
        inspectionId: input.inspectionId,
        sourceId: input.sourceType === 'purchase_order' ? input.sourceId : undefined,
        lines: input.lines,
      });
      // 加片二：只有带 fqcInspectionId 才走 FQC 校验；不带时这段完全不执行，老路径不变。
      if (input.fqcInspectionId !== undefined) {
        if (input.reason !== 'production_receipt' || workOrderId === null) {
          throw new IqcRuleError('fqc-not-releasable', 'reason-or-workOrder');
        }
        await reserveFqcInspection(knex, {
          fqcInspectionId: input.fqcInspectionId,
          workOrderId,
          reason: input.reason,
          lines: input.lines.map((line) => ({
            itemId: line.itemId,
            qty: line.qty,
            fqcInspectionLineId: line.fqcInspectionLineId,
          })),
        });
      }
      await assertStockDicts(tx, input.projectCode);
      let handlerUserId: string | null = null;
      if (input.handlerUserId !== undefined && input.handlerUserId !== null) {
        await requireActivePerson(knex, input.handlerUserId);
        handlerUserId = input.handlerUserId;
      } else if (input.handlerUserId === undefined && await isActivePerson(knex, byUserId)) {
        handlerUserId = byUserId;
      }
      if (input.takerUserId !== undefined && input.takerUserId !== null) {
        await requireActivePerson(knex, input.takerUserId);
      }
      if (input.takerDepartmentId !== undefined && input.takerDepartmentId !== null) {
        await requireDepartment(knex, input.takerDepartmentId);
      }
      // R-071 条目 3：销售员必须是在职员工（422 STOCK_PERSON_INVALID）。
      if (input.salespersonUserId !== undefined && input.salespersonUserId !== null) {
        await requireActivePerson(knex, input.salespersonUserId);
      }
      // 带订单来源时按源单行补齐价格三键；没有来源或不是订单来源时逐字段照旧。
      const lines = await pricedLinesFromSource(knex, { ...input, sourceType, sourceId });
      const amounts = computedAmounts(lines);
      const totals = headerTotals(amounts, input.discountAmount ?? 0);
      const now = new Date();
      // RS-INV-002：勾选（或缺省）走发号器；显式手填时不消耗发号器序列。
      const handDocNo = handDocNoOf(input);
      const docNo = handDocNo ?? await this.codes.nextCode(
        tx,
        input.docType === 'in' ? CODE_PREFIXES.inbound : CODE_PREFIXES.outbound,
      );
      const id = randomUUID();
      try {
        await knex('stock_docs').insert({
          id,
          doc_no: docNo,
          doc_type: input.docType,
          reason: input.reason,
          status: 'draft',
          remark: input.remark ?? '',
          source_type: sourceType ?? null,
          source_id: sourceId ?? null,
          ...(input.sourceSystem === undefined ? {} : { source_system: input.sourceSystem }),
          created_by_id: byUserId,
          doc_date: input.docDate ?? today(),
          partner_id: input.partnerId ?? null,
          contact_name: input.contactName ?? null,
          contact_phone: input.contactPhone ?? null,
          delivery_address: input.deliveryAddress ?? null,
          customer_order_no: input.customerOrderNo ?? null,
          project_code: input.projectCode ?? null,
          handler_user_id: handlerUserId,
          taker_department_id: input.takerDepartmentId ?? null,
          taker_user_id: input.takerUserId ?? null,
          logistics_company: input.logisticsCompany ?? null,
          logistics_no: input.logisticsNo ?? null,
          seller_name: input.sellerName ?? null,
          salesperson_user_id: input.salespersonUserId ?? null,
          discount_amount: totals.discountAmount,
          total_qty: totals.totalQty,
          tax_included_total: totals.taxIncludedTotal,
          tax_excluded_total: totals.taxExcludedTotal,
          tax_total: totals.taxTotal,
          payable_total: totals.payableTotal,
          stocktaking_id: input.stocktakingId ?? null,
          transfer_doc_id: input.transferDocId ?? null,
          return_doc_id: input.returnDocId ?? null,
          outsourcing_order_id: input.outsourcingOrderId ?? null,
          inspection_id: input.inspectionId ?? null,
          fqc_inspection_id: input.fqcInspectionId ?? null,
          oqc_inspection_id: input.oqcInspectionId ?? null,
          work_order_id: workOrderId,
          production_issue_id: input.productionIssueId ?? null,
          material_return_id: input.materialReturnId ?? null,
          created_at: now,
          updated_at: now,
        });
      } catch (error) {
        // 委外回厂的并发唯一冲突不是单号撞车：原样抛给委外服务映射成
        // OUTSOURCE_ALREADY_RECEIVED；其余唯一冲突才是手填单号撞上已有单据。
        if (isOutsourceReceiptConflict(error)) throw error;
        // 手填单号撞上已有单据（任何类型）：409，让用户换一个号，不回滚发号器。
        if (isUniqueConstraintViolation(error)) return fail('doc-no-taken');
        throw error;
      }
      await this.insertLines(knex, id, lines, amounts);
      if (input.productUnitCodes !== undefined) {
        // R-092：先有行 id 才能把批次与入库行回填到码上；绑定与建单同一事务。
        const boundLines = await knex('stock_doc_lines')
          .select(['id', 'item_id as itemId', 'batch_no as batchNo', 'qty'])
          .where({ doc_id: id }).orderBy('id', 'asc') as readonly {
            id: string; itemId: string; batchNo: string; qty: number | string;
          }[];
        await this.productUnits.bindReceipt(tx, {
          workOrderId: input.workOrderId ?? '',
          codes: input.productUnitCodes,
          stockDocId: id,
          lines: boundLines.map((line) => ({
            id: String(line.id), itemId: String(line.itemId),
            batchNo: String(line.batchNo ?? ''), qty: Number(line.qty),
          })),
        });
      }
      await this.docFiles.bind(knex, 'stock_doc', id, input.fileIds, byUserId);
      await logOperation(knex, op, {
        docType: 'stockDocs', docId: id, docNo, action: 'create',
        changeSummary: {
          changed: [
            ...lineChanges(lines),
            ...(input.remark === undefined ? [] : [{ field: 'remark', after: input.remark }]),
            { field: 'status', after: 'draft' },
          ],
        },
      });
      return await this.detailIn(tx, id, true, this.docFiles);
    });
  }

  public async updateDoc(
    id: string,
    input: UpdateDocInput,
    byUserId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<StockDocRecord> {
    return await this.inTransaction(transaction, async (tx) => {
      const knex = await this.knex(tx);
      // 先看单据状态，再校验内容：已过账的草稿无论带什么内容都回 doc-not-draft。
      const currentState = await this.requireDraft(knex, id);
      // R-119 第二片：审批中与已通过的其他出库草稿锁改（驳回后才放回可改）。
      if (isManualOtherOutRow(currentState)) {
        const approvalStatus = await approvalStatusOf(knex, currentState.approval_ref);
        if (approvalStatus === 'submitted' || approvalStatus === 'processing') {
          fail('approval-pending');
        }
        if (approvalStatus === 'approved') fail('approval-approved');
      }
      validateDoc(input);
      // RS-INV-002：显式手填时改草稿的单号；勾选（或缺省）时忽略传入的 docNo，原号不动。
      const handDocNo = handDocNoOf(input);
      await this.requireWarehouses(knex, input.lines);
      await assertItemsActive(knex, input.lines.map((line) => line.itemId));
      const current = await knex<DocRow>('stock_docs').where({ id }).first();
      if (current === undefined) return fail('doc-not-found');
      const effectiveReason: DocReason = input.reason ?? (current.reason as DocReason);
      // 库里的 null 表示没有来源；按 undefined 处理，不能让补丁把「没带」误判成「带了」。
      const effectiveSourceType = input.sourceType === undefined
        ? (current.source_type ?? undefined) as SourceType | undefined
        : input.sourceType;
      const effectiveSourceId = input.sourceId === undefined ? (current.source_id ?? undefined) : input.sourceId;
      // R-070：带检验单的草稿按新行重新校验可入库余额；算占用时排除本单原行。
      // 请求里带了 inspectionId 且与库里不一致就是试图换检验单，显式拒绝，不静默忽略。
      const storedInspectionId = current.inspection_id;
      if (input.inspectionId !== undefined && input.inspectionId !== storedInspectionId) {
        throw new IqcRuleError('iqc-not-releasable', 'inspectionId cannot be changed');
      }
      if (storedInspectionId !== null && storedInspectionId !== undefined) {
        await reserveInspection(knex, {
          inspectionId: storedInspectionId,
          sourceId: effectiveSourceType === 'purchase_order' ? effectiveSourceId : undefined,
          lines: input.lines,
          excludeDocId: id,
        });
      }
      // 加片二：改草稿时用库里最新占用重查 FQC 可入库上限，排除本单原行；
      // 换检验单显式拒绝，不静默忽略。不带 FQC 键的草稿逐字节照旧。
      const storedFqcInspectionId = current.fqc_inspection_id;
      if (input.fqcInspectionId !== undefined &&
          input.fqcInspectionId !== storedFqcInspectionId) {
        throw new IqcRuleError('fqc-not-releasable', 'fqcInspectionId cannot be changed');
      }
      if (storedFqcInspectionId !== null && storedFqcInspectionId !== undefined) {
        await reserveFqcInspection(knex, {
          fqcInspectionId: storedFqcInspectionId,
          workOrderId: current.work_order_id ?? effectiveSourceId,
          reason: effectiveReason,
          mode: 'patch',
          excludeDocId: id,
          lines: input.lines.map((line) => ({
            itemId: line.itemId,
            qty: line.qty,
            fqcInspectionLineId: line.fqcInspectionLineId,
          })),
        });
      }
      await assertPartnerReason(knex, effectiveReason,
        input.partnerId === undefined ? current.partner_id : input.partnerId);
      await assertSourceRules(
        knex,
        { ...input, reason: effectiveReason, sourceType: effectiveSourceType, sourceId: effectiveSourceId },
        id,
      );
      await assertStockDicts(tx, input.projectCode);
      if (input.handlerUserId !== undefined && input.handlerUserId !== null) {
        await requireActivePerson(knex, input.handlerUserId);
      }
      if (input.takerUserId !== undefined && input.takerUserId !== null) {
        await requireActivePerson(knex, input.takerUserId);
      }
      if (input.takerDepartmentId !== undefined && input.takerDepartmentId !== null) {
        await requireDepartment(knex, input.takerDepartmentId);
      }
      // R-071 条目 3：销售员必须是在职员工（422 STOCK_PERSON_INVALID）。
      if (input.salespersonUserId !== undefined && input.salespersonUserId !== null) {
        await requireActivePerson(knex, input.salespersonUserId);
      }
      try {
        await knex('stock_docs').where({ id }).update({
          ...(handDocNo === null ? {} : { doc_no: handDocNo }),
          ...(input.reason === undefined ? {} : { reason: input.reason }),
          ...(input.remark === undefined ? {} : { remark: input.remark }),
          ...(input.sourceType === undefined ? {} : { source_type: input.sourceType }),
          ...(input.sourceId === undefined ? {} : { source_id: input.sourceId }),
          ...(input.docDate === undefined ? {} : { doc_date: input.docDate }),
          ...(input.partnerId === undefined ? {} : { partner_id: input.partnerId }),
          ...(input.contactName === undefined ? {} : { contact_name: input.contactName }),
          ...(input.contactPhone === undefined ? {} : { contact_phone: input.contactPhone }),
          ...(input.deliveryAddress === undefined ? {} : { delivery_address: input.deliveryAddress }),
          ...(input.customerOrderNo === undefined ? {} : { customer_order_no: input.customerOrderNo }),
          ...(input.projectCode === undefined ? {} : { project_code: input.projectCode }),
          ...(input.handlerUserId === undefined ? {} : { handler_user_id: input.handlerUserId }),
          ...(input.takerDepartmentId === undefined ? {} : { taker_department_id: input.takerDepartmentId }),
          ...(input.takerUserId === undefined ? {} : { taker_user_id: input.takerUserId }),
          ...(input.logisticsCompany === undefined ? {} : { logistics_company: input.logisticsCompany }),
          ...(input.logisticsNo === undefined ? {} : { logistics_no: input.logisticsNo }),
          ...(input.sellerName === undefined ? {} : { seller_name: input.sellerName }),
          ...(input.salespersonUserId === undefined ? {} : { salesperson_user_id: input.salespersonUserId }),
          updated_at: new Date(),
        });
      } catch (error) {
        // 这条 UPDATE 不写 outsourcing_order_id，撞不到回厂索引；分类仍与建单一致，
        // 将来更新语句动到那几列时不会把委外冲突吞成单号问题。
        if (isOutsourceReceiptConflict(error)) throw error;
        // 手填单号撞上别的单据：409，草稿原号与本次改动一并回滚。
        if (isUniqueConstraintViolation(error)) return fail('doc-no-taken');
        throw error;
      }
      await knex('stock_doc_lines').where({ doc_id: id }).delete();
      await this.insertLines(knex, id, input.lines, computedAmounts(input.lines));
      const finalLines = await this.linesAsInputs(knex, id);
      const header = await knex<DocRow>('stock_docs').where({ id }).first();
      if (header === undefined) return fail('doc-not-found');
      const totals = headerTotals(
        computedAmounts(finalLines),
        input.discountAmount ?? num(header.discount_amount ?? 0),
      );
      await knex('stock_docs').where({ id }).update({
        discount_amount: totals.discountAmount,
        total_qty: totals.totalQty,
        tax_included_total: totals.taxIncludedTotal,
        tax_excluded_total: totals.taxExcludedTotal,
        tax_total: totals.taxTotal,
        payable_total: totals.payableTotal,
      });
      await this.docFiles.bind(knex, 'stock_doc', id, input.fileIds, byUserId);
      await logOperation(knex, op, {
        docType: 'stockDocs', docId: id, docNo: String(current.doc_no), action: 'update',
        changeSummary: {
          changed: [
            ...(input.remark === undefined ? []
              : [{ field: 'remark', before: String(current.remark), after: input.remark }]),
            ...lineChanges(input.lines),
          ],
        },
      });
      return await this.detailIn(tx, id, true, this.docFiles);
    });
  }

  public async post(
    id: string,
    byUserId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
    /** R-117 特批：只由持窄动作的端点传入，必须带原因，落库前写操作记录。 */
    waiver?: { readonly reason: string },
    options?: PostOptions,
  ): Promise<StockDocRecord> {
    return await this.inTransaction(transaction, async (tx) => {
      const knex = await this.knex(tx);
      const header = await this.requireDraft(knex, id);
      // R-119 第二片：手工新建的其他出库必须审批通过才能过账；管理员直通，
      // 系统生成的其他出库由来源标记排除在外，不必走到这里。
      if (
        isManualOtherOutRow(header) &&
        options?.directPost !== true &&
        options?.systemGenerated !== true
      ) {
        await assertApprovalForPost(knex, header.approval_ref);
      }
      // R1：销售出库过账必须有来源销售订单，而且订单还在可发货状态。
      if (header.reason === 'sales_issue') {
        if (header.source_type !== 'sales_order' || header.source_id === null) {
          return fail('source-required', id);
        }
        const order = await knex<{ id: string; status: string }>('sales_orders')
          .select('status').where({ id: header.source_id }).first();
        if (order === undefined || !['ordered', 'partially_shipped'].includes(order.status)) {
          return fail('source-invalid', header.source_id);
        }
      }
      // R3：内部领用必须有领用部门与领用人。
      if (header.reason === 'internal_use' &&
          (header.taker_department_id === null || header.taker_user_id === null)) {
        return fail('taker-required', id);
      }
      const lines = await knex<LineRow>('stock_doc_lines')
        .where({ doc_id: id })
        .orderBy('id', 'asc');
      // R-117：带 OQC 回链的销售出库，过账这一刻校验 OQC 是否已通过。
      // 不带回链时这段完全不执行，老路径逐字节照旧。特批跳过闸门，但必须在同一事务
      // 里写一条带原因的 oqc-waive 操作记录；没有回链时不许凭空特批。
      const oqcInspectionId = header.oqc_inspection_id;
      if (oqcInspectionId !== null && oqcInspectionId !== undefined) {
        if (waiver !== undefined) {
          await recordOperation(
            knex,
            op?.actor ?? { actorId: byUserId, actorName: byUserId },
            {
              docType: 'stockDocs', docId: id, docNo: String(header.doc_no),
              action: 'oqc-waive', reason: waiver.reason,
              changeSummary: {
                changed: [{ field: 'oqcInspectionId', after: oqcInspectionId }],
              },
              requestId: op?.requestId ?? randomUUID(),
              whitelist: ['oqcInspectionId', 'status'],
              sensitiveFields: [],
            },
          );
        } else {
          await reserveOqcInspection(knex, {
            oqcInspectionId,
            reason: header.reason,
            excludeDocId: id,
            lines: lines.map((line) => ({ itemId: line.item_id, qty: num(line.qty) })),
          });
        }
      } else if (waiver !== undefined) {
        throw new IqcRuleError('oqc-not-releasable', 'no-oqc-inspection');
      }
      // R-020 复刻波 3：完工入库在过账这一刻再锁工单重查一次上限，
      // 两张草稿分别建单后同时过账也不能把末道工序良品入库两遍。
      if (header.reason === 'production_receipt' && header.work_order_id !== null) {
        await assertReceiptQty(
          knex,
          header.work_order_id,
          lines.reduce((sum, line) => sum + num(line.qty), 0),
          id,
          true,
        );
      }
      const at = new Date();
      for (const line of lines) {
        // 没有现存量行就先插零行；ON CONFLICT 会等到另一事务提交后才继续。
        await knex.raw(
          `insert into stock_balances (item_id, warehouse_id, batch_no, qty)
           values (?, ?, ?, 0) on conflict do nothing`,
          [line.item_id, line.warehouse_id, line.batch_no],
        );
        const locked = await knex.raw<{ rows?: readonly { qty: string | number }[] }>(
          `select qty from stock_balances
            where item_id = ? and warehouse_id = ? and batch_no = ? for update`,
          [line.item_id, line.warehouse_id, line.batch_no],
        );
        const balanceRow = locked.rows?.[0];
        if (balanceRow === undefined) return fail('insufficient', line.item_id);
        const before = num(balanceRow.qty);
        const delta = header.doc_type === 'in' ? num(line.qty) : -num(line.qty);
        const after = before + delta;
        if (after < 0) return fail('insufficient', line.item_id);
        await knex('stock_balances')
          .where({
            item_id: line.item_id,
            warehouse_id: line.warehouse_id,
            batch_no: line.batch_no,
          })
          .update({ qty: after });
        await knex('stock_transactions').insert({
          id: randomUUID(),
          doc_id: id,
          doc_line_id: line.id,
          doc_no: header.doc_no,
          item_id: line.item_id,
          warehouse_id: line.warehouse_id,
          batch_no: line.batch_no,
          qty_delta: delta,
          balance_after: after,
          at,
          by_user_id: byUserId,
        });
      }
      await knex('stock_docs').where({ id }).update({
        status: 'posted',
        posted_at: at,
        posted_by_id: byUserId,
        updated_at: at,
      });
      // R-021/R-022：来源单据是订单时，在同一个事务里回写订单进度。
      await syncOrderProgress(knex, header);
      // R-094：委外来源单据过账时按行核对上限并推进委外单状态，同事务回滚。
      await syncOutsourcingProgress(knex, header, lines);
      // R-119 第二片：管理员直通一张审批中的其他出库时，同事务结束未完成审批。
      if (options?.directPost === true) {
        await this.abortOpenApproval(
          tx, knex, header.approval_ref, byUserId, op, '管理员直通',
        );
      }
      await logOperation(knex, op, {
        docType: 'stockDocs', docId: id, docNo: String(header.doc_no), action: 'post',
        changeSummary: { changed: [{ field: 'status', before: 'draft', after: 'posted' }] },
      });
      return await this.detailIn(tx, id, true, this.docFiles);
    });
  }

  /**
   * R-119 第二片：手工新建的其他出库提交审批。
   * 锁定单据行后检查状态、解析审批人（部门主管链，回落 root）、建审批单并写审批单标识；
   * 同一张单的并发提交串行化，只有一次会建单。
   */
  public async submitApproval(
    id: string,
    byUserId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<StockDocRecord> {
    return await this.inTransaction(transaction, async (tx) => {
      const knex = await this.knex(tx);
      const header = await this.requireDraft(knex, id);
      if (!isManualOtherOutRow(header)) fail('approval-scope-invalid');
      const currentStatus = await approvalStatusOf(knex, header.approval_ref);
      if (currentStatus === 'submitted' || currentStatus === 'processing') {
        fail('approval-pending');
      }
      if (currentStatus === 'approved') fail('approval-approved');

      const actorName = op?.actor.actorName ?? (await userNameOf(knex, byUserId)) ?? byUserId;
      const approvers = await this.approvers.resolveApplicantDepartment(tx, byUserId);
      if (approvers.length === 0) fail('approval-failed');
      const snapshot = await stockApprovalSnapshot(
        knex, id, header, approvers, actorName, dayString, num,
      );

      let approvalRef = '';
      try {
        const approval = await this.approvals.create({
          collectionName: 'stockDocs',
          dataKey: id,
          workflowKey: 'stock_doc_other_out',
          data: snapshot,
          submit: true,
        }, {
          id: byUserId,
          name: actorName,
          ...(op?.requestId === undefined ? {} : { requestId: op.requestId }),
        }, INTERNAL_APPROVAL_POLICY, tx, false);
        approvalRef = approval.id;
      } catch (error) {
        if (error instanceof StockRuleError) throw error;
        fail('approval-failed', error instanceof Error ? error.message : String(error));
      }

      await knex('stock_docs').where({ id }).update({
        [APPROVAL_COLUMN]: approvalRef,
        updated_at: new Date(),
      });
      await recordStockApprovalSubmitted(
        knex, op, byUserId, actorName, id, String(header.doc_no), approvalRef,
      );
      return await this.detailIn(tx, id, true, this.docFiles);
    });
  }

  /** R-119 第二片：审批终态在转移事务里补一条操作记录（通过 / 驳回）。 */
  public async onApprovalFinal(event: StockDocApprovalFinalEvent): Promise<void> {
    const tx = event.transactionHandle as DatabaseConnection;
    const knex = await this.knex(tx);
    await recordStockDocApprovalFinal(knex, event);
  }

  /**
   * R-119 第二片：作废 / 管理员直通时结束仍挂在这张单上的未完成审批。
   * 同一事务里由审批服务 abort：轮次与待办收场、审批单进终态 aborted，
   * 审批人不能再批；已终态（approved/rejected/returned）不动。
   */
  private async abortOpenApproval(
    tx: DatabaseConnection,
    knex: Knex,
    approvalRef: string | null,
    byUserId: string,
    op: OperationContext | undefined,
    reason: string,
  ): Promise<boolean> {
    if (approvalRef === null || approvalRef === '') return false;
    const status = await approvalStatusOf(knex, approvalRef, true);
    if (status !== 'draft' && status !== 'submitted' && status !== 'processing') return false;
    const found = await tx.repository<ApprovalRow>('approvals')
      .withPolicy(INTERNAL_APPROVAL_POLICY)
      .findOne({ filter: { id: approvalRef } });
    if (found === null || found === undefined || typeof found.id !== 'string') return false;
    const approval = found as ApprovalRow;
    const actorName = op?.actor.actorName ?? await userNameOf(knex, byUserId) ?? byUserId;
    await this.approvals.abort(
      approval,
      { id: byUserId, name: actorName, ...(op === undefined ? {} : { requestId: op.requestId }) },
      reason,
      tx,
    );
    return true;
  }

  public async void(
    id: string,
    byUserId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
    reason?: string,
  ): Promise<StockDocRecord> {
    return await this.inTransaction(transaction, async (tx) => {
      const knex = await this.knex(tx);
      const header = await this.requireVoidable(knex, id);
      await this.abortOpenApproval(
        tx, knex, header.approval_ref, byUserId, op,
        reason === undefined || reason.trim() === ''
          ? '出库单作废'
          : `出库单作废：${reason.trim()}`,
      );
      if (header.status === 'posted') {
        // 加片二：带 FQC 的已过账完工入库作废必须冲回库存与流水，不能只翻状态放回占用。
        // 照 R-020 加片三的做法生成一张反向出库单走过账，fqcInspectionId 留在原单上。
        const lines = await this.linesAsInputs(knex, id);
        const reverse = await this.createDoc({
          docType: 'out',
          reason: 'other_out',
          remark: 'FQC 完工入库作废冲回',
          lines,
        }, byUserId, tx, op === undefined ? undefined : {
          ...op, generatedReason: `FQC 完工入库作废冲回生成（${id}）`,
        });
        await this.post(String(reverse.id), byUserId, tx, op === undefined ? undefined : {
          ...op, generatedReason: `FQC 完工入库作废冲回生成（${id}）`,
        }, undefined, { systemGenerated: true });
      }
      await knex('stock_docs').where({ id }).update({
        status: 'void',
        updated_at: new Date(),
      });
      await logOperation(knex, op, {
        docType: 'stockDocs', docId: id, docNo: String(header.doc_no), action: 'void',
        reason,
        changeSummary: { changed: [{ field: 'status', before: header.status, after: 'void' }] },
      });
      return await this.detailIn(tx, id, true, this.docFiles);
    });
  }

  /** 草稿照旧只翻状态；只有带 fqcInspectionId 的已过账完工入库才额外允许作废并冲回。 */
  private async requireVoidable(
    knex: Knex,
    id: string,
  ): Promise<{
    doc_no: string;
    status: string;
    reason: string;
    fqc_inspection_id: string | null;
    approval_ref: string | null;
  }> {
    const result = await knex.raw<{
      rows?: readonly {
        doc_no: string;
        status: string;
        reason: string;
        fqc_inspection_id: string | null;
        approval_ref: string | null;
      }[];
    }>(
      `select doc_no, status, reason, fqc_inspection_id,
              ${APPROVAL_COLUMN} as approval_ref
         from stock_docs where id = ? for update`,
      [id],
    );
    const row = result.rows?.[0];
    if (row === undefined) return fail('doc-not-found');
    if (row.status === 'void') return fail('doc-not-draft');
    if (row.status === 'posted') {
      const canReverse = row.reason === 'production_receipt' &&
        row.fqc_inspection_id !== null && row.fqc_inspection_id !== undefined;
      if (!canReverse) return fail('doc-not-draft');
      return row;
    }
    if (row.status !== 'draft') return fail('doc-not-draft');
    return row;
  }

  private async requireDraft(
    knex: Knex,
    id: string,
  ): Promise<{
    doc_no: string;
    doc_type: string;
    status: string;
    reason: string;
    source_type: string | null;
    source_id: string | null;
    doc_date: string | Date | null;
    remark: string;
    approval_ref: string | null;
    stocktaking_id: string | null;
    transfer_doc_id: string | null;
    outsourcing_order_id: string | null;
    source_system: string | null;
    taker_department_id: string | null;
    taker_user_id: string | null;
    work_order_id: string | null;
    oqc_inspection_id: string | null;
  }> {
    const result = await knex.raw<{
      rows?: readonly {
        doc_no: string;
        doc_type: string;
        status: string;
        reason: string;
        source_type: string | null;
        source_id: string | null;
        doc_date: string | Date | null;
        remark: string;
        approval_ref: string | null;
        stocktaking_id: string | null;
        transfer_doc_id: string | null;
        outsourcing_order_id: string | null;
        source_system: string | null;
        taker_department_id: string | null;
        taker_user_id: string | null;
        work_order_id: string | null;
        oqc_inspection_id: string | null;
      }[];
    }>(
      `select doc_no, doc_type, status, reason, source_type, source_id,
              doc_date, remark, ${APPROVAL_COLUMN} as approval_ref,
              stocktaking_id, transfer_doc_id,
              outsourcing_order_id, source_system,
              taker_department_id, taker_user_id, work_order_id, oqc_inspection_id
         from stock_docs where id = ? for update`,
      [id],
    );
    const row = result.rows?.[0];
    if (row === undefined) return fail('doc-not-found');
    if (row.status !== 'draft') return fail('doc-not-draft');
    return row;
  }

  private async insertLines(
    knex: Knex,
    docId: string,
    lines: readonly StockLineInput[],
    amounts: readonly AmountLineResult[],
  ): Promise<void> {
    for (const [index, line] of lines.entries()) {
      const amount = amounts[index];
      await knex('stock_doc_lines').insert({
        id: randomUUID(),
        doc_id: docId,
        item_id: line.itemId.trim(),
        warehouse_id: line.warehouseId.trim(),
        batch_no: line.batchNo ?? '',
        qty: line.qty,
        // 单价与税率是两件事：没税率时金额不算，但带过来的含税单价仍要落库。
        tax_included_price: amount.price ?? line.taxIncludedPrice ?? null,
        tax_excluded_price: amount.taxExcludedPrice,
        tax_rate: amount.taxRate,
        tax_excluded_amount: amount.taxExcludedAmount,
        tax_amount: amount.taxAmount,
        tax_included_amount: amount.taxIncludedAmount,
        production_date: line.productionDate ?? null,
        expiry_date: line.expiryDate ?? null,
        note: line.note ?? null,
        issue_line_id: line.issueLineId ?? null,
        unit_relation: line.unitRelation ?? null,
        base_qty: line.baseQty ?? null,
        aux_unit: line.auxUnit ?? null,
      });
    }
  }

  /** 从库里的最终行还原金额输入，改草稿后头上合计能重算。 */
  private async linesAsInputs(knex: Knex, docId: string): Promise<readonly StockLineInput[]> {
    const rows = await knex<LineRow>('stock_doc_lines')
      .where({ doc_id: docId }).orderBy('id', 'asc');
    return rows.map((row) => ({
      itemId: row.item_id,
      warehouseId: row.warehouse_id,
      batchNo: row.batch_no,
      qty: num(row.qty),
      unitRelation: row.unit_relation ?? null,
      baseQty: nullableNum(row.base_qty),
      auxUnit: row.aux_unit ?? null,
      taxIncludedPrice: nullableNum(row.tax_included_price),
      taxExcludedPrice: nullableNum(row.tax_excluded_price),
      taxRate: nullableNum(row.tax_rate),
      productionDate: nullIfDate(row.production_date),
      expiryDate: nullIfDate(row.expiry_date),
      note: row.note,
    }));
  }

  private async detailIn(
    tx: DatabaseConnection,
    id: string,
    withPrice = true,
    docFiles?: DocFiles,
  ): Promise<StockDocRecord> {
    const knex = await this.knex(tx);
    const row = await knex<DocRow>('stock_docs').where({ id }).first();
    if (row === undefined) return fail('doc-not-found');
    const lines = await knex<LineRow>('stock_doc_lines')
      .where({ doc_id: id })
      .orderBy('id', 'asc');
    const refs = await refsOf(knex, [row]);
    const doc = {
      ...docView(row, lines, refs, withPrice),
      ...(await approvalFieldsOf(knex, id)),
    };
    return docFiles === undefined
      ? doc
      : { ...doc, files: await docFiles.filesOf(knex, 'stock_doc', id) };
  }
}

export const stockReaderToken: ServiceToken<StockReader> =
  createServiceToken<StockReader>('app/stock-reader');
export const stockMutationsToken: ServiceToken<StockMutations> =
  createServiceToken<StockMutations>('app/stock-mutations');

export default class InventoryProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.inventory';

  public override register(): void {
    this.app.container.singleton(stockReaderToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      return new DatabaseStockReader(database, this.app.container.resolve(docFilesToken));
    });
    this.app.container.singleton(stockMutationsToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      const codes = this.app.container.resolve(codeServiceToken);
      return new DatabaseStockMutations(
        database, codes, this.app.container.resolve(docFilesToken),
        this.app.container.resolve(productUnitsToken),
        this.app.container.resolve(approvalsServiceToken),
        this.app.container.resolve(approverResolutionServiceToken),
      );
    });
  }
}