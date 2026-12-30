import { ApiClientError } from '@nocobase/app-client';

import type { FieldErrors } from '#components/erp/form-dialog';
import {
  errorText,
  localizedErrorText,
  type Translate,
} from '#components/erp/messages';
import { TABLE_URL_KEYS } from '#hooks/use-table-url-state';

import { parseDate, parseDecimal } from '../orders/model.js';
import type { DocReason, SourceType, StockDoc, StockLineInput } from './client.js';

/** 列表记在地址栏里的键：从单据回到列表时原样带着（搜索、状态、创建时间、分页）。 */
export const STOCK_DOC_LIST_KEYS = [
  'q',
  'status',
  'from',
  'to',
  'reason',
  'partnerId',
  'projectCode',
  'warehouseId',
  'itemId',
  'sourceType',
  'sourceId',
  'dateField',
  ...TABLE_URL_KEYS,
] as const;

/** 明细一行的表单值：数量与单价是文本，提交前换成数。 */
export interface LineFormValues {
  /** 这一行的键：已保存的行用明细 id，新加的行现编一个。 */
  readonly key: string;
  readonly itemId: string;
  readonly warehouseId: string;
  readonly batchNo: string;
  readonly qty: string;
  /** R-071 条目 3：单位关系 / 基本单位数量 / 辅助单位，只记录。 */
  readonly unitRelation: string;
  readonly baseQty: string;
  readonly auxUnit: string;
  /** R-070：从检验单选行时记下检验明细 id，普通入库是空串。 */
  readonly inspectionLineId: string;
  /** R-070 加片二：从 FQC 选行时记下检验明细 id，普通入库是空串。 */
  readonly fqcInspectionLineId: string;
  /** 只在本地作超量校验的可入库余额，不发给服务端。 */
  readonly fqcRemainQty: string;
  readonly taxIncludedPrice: string;
  readonly taxExcludedPrice: string;
  readonly taxRate: string;
  readonly productionDate: string;
  readonly expiryDate: string;
  readonly note: string;
}

export interface DocFormValues {
  readonly reason: DocReason;
  readonly remark: string;
  readonly lines: readonly LineFormValues[];
  // R-020 加片：金额由服务端算，表单只录原始输入。
  readonly docDate: string;
  readonly partnerId: string;
  readonly contactName: string;
  readonly contactPhone: string;
  readonly deliveryAddress: string;
  readonly customerOrderNo: string;
  readonly projectCode: string;
  readonly handlerUserId: string;
  readonly takerDepartmentId: string;
  readonly takerUserId: string;
  /** R-071 条目 3：出库单表头的物流与销售方；销售员存账号标识。 */
  readonly logisticsCompany: string;
  readonly logisticsNo: string;
  readonly sellerName: string;
  readonly salespersonUserId: string;
  readonly discountAmount: string;
  readonly fileIds: readonly string[];
  /** 带来源的单：从订单选择时带入，与明细一起保存；端点据此校验行与数量。 */
  readonly sourceType: SourceType | null;
  readonly sourceId: string | null;
  /** R-070：采购入库从检验单选单时记录检验单 id；空串不发送。 */
  readonly inspectionId: string;
  /** R-070 加片二：完工入库从 FQC 选单时的检验单 id 与工单 id；空串不发送。 */
  readonly fqcInspectionId: string;
  readonly workOrderId: string;
  /** R-092：完工入库录到的单台码，一台一码；只有非空才写进请求体。 */
  readonly productUnitCodes: readonly string[];
  // RS-INV-002：默认勾选用系统编号；不勾选时 docNo 才可填、才发请求体。
  readonly useSystemNumber: boolean;
  readonly docNo: string;
  /** 端点回过加片的键才在编辑时送 null 清空；老单据不夹带新键。 */
  readonly hasAddons: boolean;
}

let sequence = 0;

export const emptyLine = (): LineFormValues => ({
  key: `new-${(sequence += 1)}`,
  itemId: '',
  warehouseId: '',
  batchNo: '',
  qty: '',
  unitRelation: '',
  baseQty: '',
  auxUnit: '',
  inspectionLineId: '',
  fqcInspectionLineId: '',
  fqcRemainQty: '',
  taxIncludedPrice: '',
  taxExcludedPrice: '',
  taxRate: '',
  productionDate: '',
  expiryDate: '',
  note: '',
});

const blank = {
  docDate: '',
  partnerId: '',
  contactName: '',
  contactPhone: '',
  deliveryAddress: '',
  customerOrderNo: '',
  projectCode: '',
  handlerUserId: '',
  takerDepartmentId: '',
  takerUserId: '',
  logisticsCompany: '',
  logisticsNo: '',
  sellerName: '',
  salespersonUserId: '',
  discountAmount: '',
  fileIds: [],
  sourceType: null,
  sourceId: null,
  inspectionId: '',
  fqcInspectionId: '',
  workOrderId: '',
  productUnitCodes: [],
  useSystemNumber: true,
  docNo: '',
  hasAddons: false,
} as const;

/** 手工新建：一行空明细，类型默认是不带来源的那一种。 */
export const emptyForm = (reason: DocReason): DocFormValues => ({
  reason,
  remark: '',
  lines: [emptyLine()],
  ...blank,
});

/** 编辑：原样带出这一张。 */
export const formOf = (doc: StockDoc): DocFormValues => ({
  reason: doc.reason,
  remark: doc.remark,
  lines: doc.lines.map((line) => ({
    key: line.id,
    itemId: line.itemId,
    warehouseId: line.warehouseId,
    batchNo: line.batchNo,
    qty: String(line.qty),
    unitRelation: line.unitRelation ?? '',
    baseQty:
      line.baseQty === null || line.baseQty === undefined
        ? ''
        : String(line.baseQty),
    auxUnit: line.auxUnit ?? '',
    inspectionLineId: '',
    fqcInspectionLineId: '',
    fqcRemainQty: '',
    taxIncludedPrice:
      line.taxIncludedPrice === null || line.taxIncludedPrice === undefined
        ? ''
        : String(line.taxIncludedPrice),
    taxExcludedPrice:
      line.taxExcludedPrice === null || line.taxExcludedPrice === undefined
        ? ''
        : String(line.taxExcludedPrice),
    taxRate: line.taxRate === null || line.taxRate === undefined ? '' : String(line.taxRate),
    productionDate: line.productionDate ?? '',
    expiryDate: line.expiryDate ?? '',
    note: line.note ?? '',
  })),
  docDate: doc.docDate ?? '',
  partnerId: doc.partnerId ?? '',
  contactName: doc.contactName ?? '',
  contactPhone: doc.contactPhone ?? '',
  deliveryAddress: doc.deliveryAddress ?? '',
  customerOrderNo: doc.customerOrderNo ?? '',
  projectCode: doc.projectCode ?? '',
  handlerUserId: doc.handlerUserId ?? '',
  takerDepartmentId: doc.takerDepartmentId ?? '',
  takerUserId: doc.takerUserId ?? '',
  logisticsCompany: doc.logisticsCompany ?? '',
  logisticsNo: doc.logisticsNo ?? '',
  sellerName: doc.sellerName ?? '',
  salespersonUserId: doc.salesperson?.userId ?? '',
  discountAmount:
    doc.discountAmount === null || doc.discountAmount === undefined
      ? ''
      : String(doc.discountAmount),
  fileIds: (doc.files ?? []).map((file) => file.id),
  sourceType: doc.sourceType ?? null,
  sourceId: doc.sourceId ?? null,
  inspectionId: doc.inspectionId ?? '',
  fqcInspectionId: doc.fqcInspectionId ?? '',
  workOrderId: doc.workOrderId ?? '',
  productUnitCodes: doc.productUnitCodes ?? [],
  // RS-INV-002：编辑不提供改号入口，等价于勾选系统编号；PATCH 因此不带新键，原号不动。
  useSystemNumber: true,
  docNo: '',
  hasAddons:
    doc.docDate !== undefined ||
    doc.partnerId !== undefined ||
    doc.projectCode !== undefined ||
    doc.logisticsCompany !== undefined ||
    doc.salesperson !== undefined ||
    doc.discountAmount !== undefined ||
    doc.lines.some(
      (line) =>
        line.taxIncludedPrice !== undefined ||
        line.taxRate !== undefined ||
        line.unitRelation !== undefined,
    ) ||
    (doc.files?.length ?? 0) > 0,
});

/** 数量的写法：大于 0，小数最多四位；写得不合规返回 `undefined`。 */
export function parseQty(text: string): number | undefined {
  const value = text.trim();
  if (!/^\d+(\.\d{1,4})?$/u.test(value)) return undefined;
  const number = Number(value);
  return number > 0 ? number : undefined;
}

/** 空串在新建时不带这个键，端点回过加片的编辑送 null 以便清空。 */
function text(value: string | undefined, clear: boolean): string | null | undefined {
  const trimmed = (value ?? '').trim();
  if (trimmed) return trimmed;
  return clear ? null : undefined;
}

/** 建单与改草稿共用的那几项：类型、备注、来源、整份明细。 */
export interface DocInput {
  readonly reason: DocReason;
  readonly remark: string;
  readonly sourceType?: SourceType | null;
  readonly sourceId?: string | null;
  /** R-070：只有从检验单选单时才有；空串不带。 */
  readonly inspectionId?: string;
  /** R-070 加片二：只有从 FQC 选单时才有；两个键一起出现。 */
  readonly fqcInspectionId?: string;
  readonly workOrderId?: string;
  /** R-092：只有录了码才出现，空数组不带这个键。 */
  readonly productUnitCodes?: readonly string[];
  // RS-INV-002：勾选系统编号（或缺省）时不带这两个键，请求体与加片前逐字节一致。
  readonly useSystemNumber?: boolean;
  readonly docNo?: string;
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
  /** R-071 条目 3：出库单表头的物流与销售方；销售员是账号标识。 */
  readonly logisticsCompany?: string | null;
  readonly logisticsNo?: string | null;
  readonly sellerName?: string | null;
  readonly salespersonUserId?: string | null;
  readonly discountAmount?: number | null;
  readonly fileIds?: readonly string[];
  readonly lines: readonly StockLineInput[];
}

/**
 * 当前选得到的人员/部门标识。编辑老单据时详情页会带出建单时写进去的标识；
 * 建单端点在没传经办人时直接写当前登录人，并没有校验他是不是在职员工，
 * 把这种标识原样回送给改草稿端点会撞 `STOCK_PERSON_INVALID`，改数量也存不了。
 * 不在下拉里的标识一律不回送：用户没改这一项，服务端原有的值保持不变；
 * 真要换人只能从选项里选，选出来的必然在集合里。
 */
export interface SelectableRefs {
  readonly people: ReadonlySet<string>;
  readonly departments: ReadonlySet<string>;
}

/** 表单的值 → 请求体里改得了的那几项。调用前一定先过 `validateDocForm`。 */
export function inputOf(values: DocFormValues, selectable?: SelectableRefs): DocInput {
  const clear = values.hasAddons;
  // 从订单生成的单据：界面没填的单价、税率省略键，服务端才按来源订单行补齐（R-020 缺陷修复）。
  const orderSourced = values.sourceType === 'purchase_order' || values.sourceType === 'sales_order';
  const kept = (
    value: string,
    choices: ReadonlySet<string> | undefined,
  ): string | null | undefined => {
    // 主动清空照旧发 null；只有「表单里有一个当前选不到的非空标识」才不回送。
    if (value.trim() === '') return text(value, clear);
    return choices === undefined || choices.has(value.trim()) ? value.trim() : undefined;
  };
  const person = (value: string): string | null | undefined =>
    kept(value, selectable?.people);
  const department = (value: string): string | null | undefined =>
    kept(value, selectable?.departments);
  return {
    reason: values.reason,
    remark: values.remark.trim(),
    sourceType: values.sourceType,
    sourceId: values.sourceId,
    ...((values.inspectionId ?? '').trim()
      ? { inspectionId: values.inspectionId.trim() }
      : {}),
    ...((values.fqcInspectionId ?? '').trim() && (values.workOrderId ?? '').trim()
      ? {
          fqcInspectionId: values.fqcInspectionId.trim(),
          workOrderId: values.workOrderId.trim(),
        }
      : {}),
    ...(values.productUnitCodes.length > 0
      ? { productUnitCodes: [...values.productUnitCodes] }
      : {}),
    // RS-INV-002：取消勾选才手工发号，请求体带这两个键；勾选时不带，服务端照旧发号。
    ...(values.useSystemNumber === false
      ? { useSystemNumber: false, docNo: values.docNo.trim() }
      : {}),
    docDate: text(values.docDate, clear),
    partnerId: text(values.partnerId, clear),
    contactName: text(values.contactName, clear),
    contactPhone: text(values.contactPhone, clear),
    deliveryAddress: text(values.deliveryAddress, clear),
    customerOrderNo: text(values.customerOrderNo, clear),
    projectCode: text(values.projectCode, clear),
    handlerUserId: person(values.handlerUserId),
    takerDepartmentId: department(values.takerDepartmentId),
    takerUserId: person(values.takerUserId),
    logisticsCompany: text(values.logisticsCompany, clear),
    logisticsNo: text(values.logisticsNo, clear),
    sellerName: text(values.sellerName, clear),
    salespersonUserId: person(values.salespersonUserId),
    ...((values.discountAmount ?? '').trim()
      ? { discountAmount: Number(values.discountAmount) }
      : {}),
    ...(clear || (values.fileIds?.length ?? 0) > 0
      ? { fileIds: values.fileIds ?? [] }
      : {}),
    lines: values.lines.map(
      (line): StockLineInput => ({
        itemId: line.itemId,
        warehouseId: line.warehouseId,
        batchNo: line.batchNo.trim(),
        qty: parseQty(line.qty) ?? 0,
        ...((line.unitRelation ?? '').trim()
          ? { unitRelation: line.unitRelation.trim() }
          : clear ? { unitRelation: null } : {}),
        ...((line.baseQty ?? '').trim()
          ? { baseQty: Number(line.baseQty) }
          : clear ? { baseQty: null } : {}),
        ...((line.auxUnit ?? '').trim()
          ? { auxUnit: line.auxUnit.trim() }
          : clear ? { auxUnit: null } : {}),
        ...((line.inspectionLineId ?? '').trim()
          ? { inspectionLineId: line.inspectionLineId.trim() }
          : {}),
        ...((line.fqcInspectionLineId ?? '').trim()
          ? { fqcInspectionLineId: line.fqcInspectionLineId.trim() }
          : {}),
        ...((line.taxIncludedPrice ?? '').trim()
          ? { taxIncludedPrice: Number(line.taxIncludedPrice) }
          : clear && !orderSourced ? { taxIncludedPrice: null } : {}),
        ...((line.taxExcludedPrice ?? '').trim()
          ? { taxExcludedPrice: Number(line.taxExcludedPrice) }
          : clear && !orderSourced ? { taxExcludedPrice: null } : {}),
        ...((line.taxRate ?? '').trim()
          ? { taxRate: Number(line.taxRate) }
          : clear && !orderSourced ? { taxRate: null } : {}),
        ...((line.productionDate ?? '').trim()
          ? { productionDate: line.productionDate.trim() }
          : clear ? { productionDate: null } : {}),
        ...((line.expiryDate ?? '').trim()
          ? { expiryDate: line.expiryDate.trim() }
          : clear ? { expiryDate: null } : {}),
        ...((line.note ?? '').trim() || clear
          ? { note: (line.note ?? '').trim() || null }
          : {}),
      }),
    ),
  };
}

const MAX = {
  remark: 1000,
  batchNo: 64,
  note: 500,
  unitText: 32,
} as const;

/**
 * 提交时才校验：至少一行明细；每行物料、仓库、数量必填，数量大于 0 且小数最多四位，
 * 批号最多 64 个字符，备注最多 1000 个字符。内部领用建草稿就要有领用部门与领用人。
 * 金额由服务端算，页面只核输入的范围。
 */
export function validateDocForm(values: DocFormValues, t: Translate): FieldErrors {
  const errors: Record<string, string | undefined> = {};
  const required = t('erp.form.required');
  if ([...values.remark.trim()].length > MAX.remark)
    errors.remark = t('stockDocs.errors.remarkTooLong');
  if (values.lines.length === 0) errors.lines = t('stockDocs.errors.requiredLine');
  // RS-INV-002：取消勾选后手工单号必填；输入框本身已限 64 字符。
  if (!values.useSystemNumber && values.docNo.trim() === '')
    errors.docNo = required;
  if (values.reason === 'internal_use') {
    if (!values.takerDepartmentId)
      errors.takerDepartmentId = required;
    if (!values.takerUserId) errors.takerUserId = required;
  }
  if ((values.discountAmount ?? '').trim() && parseDecimal(values.discountAmount) === undefined)
    errors.discountAmount = t('orderDocs.errors.priceInvalid');
  values.lines.forEach((line, index) => {
    const prefix = `line.${index}.`;
    if (!line.itemId) errors[`${prefix}itemId`] = required;
    if (!line.warehouseId) errors[`${prefix}warehouseId`] = required;
    if (!line.qty.trim()) errors[`${prefix}qty`] = required;
    else if (parseQty(line.qty) === undefined)
      errors[`${prefix}qty`] = t('stockDocs.errors.invalidQty');
    // R-070 加片二：从 FQC 带出的行不许超过这一刻的可入库余额；服务端仍会再查一次。
    if (
      (line.fqcInspectionLineId ?? '').trim() &&
      (line.fqcRemainQty ?? '').trim() !== ''
    ) {
      const remain = Number(line.fqcRemainQty);
      const qty = parseQty(line.qty);
      if (
        qty !== undefined && Number.isFinite(remain) && qty > remain
      )
        errors[`${prefix}qty`] = t('stockDocs.errors.fqcExceed', {
          qty: String(remain),
        });
    }
    if ([...line.batchNo.trim()].length > MAX.batchNo)
      errors[`${prefix}batchNo`] = t('stockDocs.errors.batchTooLong');
    if ([...line.unitRelation.trim()].length > MAX.unitText)
      errors[`${prefix}unitRelation`] = t('stockDocs.errors.auxTooLong');
    if ([...line.auxUnit.trim()].length > MAX.unitText)
      errors[`${prefix}auxUnit`] = t('stockDocs.errors.auxTooLong');
    if ((line.baseQty ?? '').trim() && parseDecimal(line.baseQty) === undefined)
      errors[`${prefix}baseQty`] = t('orderDocs.errors.priceInvalid');
    if ((line.taxRate ?? '').trim()) {
      const rate = parseDecimal(line.taxRate);
      if (rate === undefined || rate < 0 || rate > 100)
        errors[`${prefix}taxRate`] = t('orderDocs.errors.taxRateInvalid');
    }
    for (const price of ['taxIncludedPrice', 'taxExcludedPrice'] as const) {
      if ((line[price] ?? '').trim() && parseDecimal(line[price]) === undefined)
        errors[`${prefix}${price}`] = t('orderDocs.errors.priceInvalid');
    }
    if ((line.productionDate ?? '').trim() && !parseDate(line.productionDate))
      errors[`${prefix}productionDate`] = t('stockDocs.errors.invalidDate');
    if ((line.expiryDate ?? '').trim() && !parseDate(line.expiryDate))
      errors[`${prefix}expiryDate`] = t('stockDocs.errors.invalidDate');
    if (
      line.productionDate && line.expiryDate &&
      line.expiryDate < line.productionDate
    )
      errors[`${prefix}expiryDate`] = t('stockDocs.errors.expiryBeforeProduction');
    if ([...(line.note ?? '').trim()].length > MAX.note)
      errors[`${prefix}note`] = t('orderDocs.errors.noteTooLong');
  });
  return errors;
}

/** 这张单是不是已经不是草稿（别处刚过账或作废）：这时把这一页重新读一遍。 */
export const isNotDraft = (error: unknown): boolean =>
  error instanceof ApiClientError && error.reason === 'STOCK_DOC_NOT_DRAFT';

/** 库存单据规则码 → 词条键。服务端缺词条时会回落到英文原话，界面按码取自己的词条。 */
const RULE_HINTS: Readonly<Record<string, string>> = {
  WAREHOUSE_INVALID: 'inventory.errors.warehouseInvalid',
  WAREHOUSE_CODE_EXISTS: 'inventory.errors.warehouseCodeExists',
  WAREHOUSE_NOT_FOUND: 'inventory.errors.warehouseNotFound',
  WAREHOUSE_CODE_IMMUTABLE: 'inventory.errors.warehouseCodeImmutable',
  WAREHOUSE_INACTIVE: 'inventory.errors.warehouseInactive',
  ITEM_INACTIVE: 'inventory.errors.itemInactive',
  ITEM_NOT_FOUND: 'inventory.errors.itemNotFound',
  STOCK_LINE_INVALID: 'inventory.errors.lineInvalid',
  STOCK_DOC_INVALID: 'inventory.errors.docInvalid',
  STOCK_DOC_REASON_INVALID: 'inventory.errors.docReasonInvalid',
  STOCK_DOC_NOT_FOUND: 'inventory.errors.docNotFound',
  STOCK_DOC_NOT_DRAFT: 'inventory.errors.docNotDraft',
  STOCK_DOC_NO_REQUIRED: 'inventory.errors.docNoRequired',
  STOCK_DOC_NO_TAKEN: 'inventory.errors.docNoTaken',
  STOCK_INSUFFICIENT: 'inventory.errors.insufficient',
  EMPTY_UPDATE: 'inventory.errors.emptyUpdate',
  STOCK_SOURCE_REQUIRED: 'inventory.errors.sourceRequired',
  STOCK_SOURCE_INVALID: 'inventory.errors.sourceInvalid',
  STOCK_SOURCE_LINE_INVALID: 'inventory.errors.sourceLineInvalid',
  STOCK_SOURCE_QTY_EXCEEDS: 'inventory.errors.sourceQtyExceeds',
  STOCK_SOURCE_NOT_ALLOWED: 'inventory.errors.sourceNotAllowed',
  STOCK_SOURCE_SYSTEM_RESERVED: 'inventory.errors.sourceSystemReserved',
  STOCK_TAKER_REQUIRED: 'inventory.errors.takerRequired',
  STOCK_PARTNER_MISMATCH: 'inventory.errors.partnerMismatch',
  STOCK_LINE_PRICE_INVALID: 'inventory.errors.linePriceInvalid',
  STOCK_DISCOUNT_INVALID: 'inventory.errors.discountInvalid',
  STOCK_DICT_CODE_INVALID: 'inventory.errors.dictCodeInvalid',
  STOCK_PERSON_INVALID: 'inventory.errors.personInvalid',
  RECEIPT_NO_GOOD: 'inventory.errors.receiptNoGood',
  RECEIPT_EXCEED_GOOD: 'inventory.errors.receiptExceedGood',
  ITEM_TYPE_INVALID: 'inventory.errors.itemTypeInvalid',
  STOCK_APPROVAL_SCOPE_INVALID: 'inventory.errors.approvalScopeInvalid',
  STOCK_APPROVAL_REQUIRED: 'inventory.errors.approvalRequired',
  STOCK_APPROVAL_NOT_APPROVED: 'inventory.errors.approvalNotApproved',
  STOCK_APPROVAL_REJECTED: 'inventory.errors.approvalRejected',
  STOCK_APPROVAL_PENDING: 'inventory.errors.approvalPending',
  STOCK_APPROVAL_APPROVED: 'inventory.errors.approvalApproved',
  STOCK_APPROVAL_FAILED: 'inventory.errors.approvalFailed',
};

/** 服务端缺词条时的英文回落原话（`Stock rule violated: …`）不拿来上屏。 */
const RAW_RULE_MESSAGE = /rule violated/iu;

/**
 * 库存单据写操作失败的那句话：有规则码先按码取词条；服务端已经翻好的具体话
 * （例如入库超量带的上限说明）仍优先，但英文回落原话不当成可显示的文案。
 */
export function stockDocErrorText(error: unknown, t: Translate): string {
  if (error instanceof ApiClientError && error.reason !== undefined) {
    const key = RULE_HINTS[error.reason];
    if (key !== undefined) {
      const localized = localizedErrorText(error);
      if (localized !== undefined && !RAW_RULE_MESSAGE.test(localized))
        return localized;
      return t(key);
    }
    const localized = localizedErrorText(error);
    if (localized !== undefined && RAW_RULE_MESSAGE.test(localized))
      return t('erp.errors.invalid');
  }
  return errorText(error, t);
}

/** 销售出库过账必须带来源销售订单（R1）。 */
export const needsSource = (doc: StockDoc): boolean =>
  doc.reason === 'sales_issue' &&
  !(doc.sourceType === 'sales_order' && Boolean(doc.sourceId));

/**
 * R-119 第二片：手工新建、原因为其他出库。系统生成的（盘点 / 调拨 / 委外 / 旧数据导入）
 * 不走审批；页面只在手工单上显示「提交审批」与审批状态。
 */
export const isManualOtherOut = (
  doc: Pick<
    StockDoc,
    | 'docType'
    | 'reason'
    | 'stocktakingId'
    | 'transferDocId'
    | 'outsourcingOrderId'
    | 'sourceSystem'
  >,
): boolean =>
  doc.docType === 'out' &&
  doc.reason === 'other_out' &&
  !doc.stocktakingId &&
  !doc.transferDocId &&
  !doc.outsourcingOrderId &&
  doc.sourceSystem !== 'legacy';
