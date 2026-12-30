import { ApiClientError } from '@nocobase/app-client';

import type { FieldErrors } from '#components/erp/form-dialog';
import { lineFieldErrors, serverMessage, type Translate } from '#components/erp/messages';
import { dateTimeText } from '#lib/format';
import { parseNumber } from '#lib/number-parse';

import type {
  CreateOrderInput,
  MakeDocumentInput,
  Order,
  OrderLine,
  StockSatisfaction,
} from './client.js';

/**
 * 订单页面的纯逻辑：表单的值、提交时才跑的校验、发给端点的形状、规则码落到哪一项下面。
 * 不碰 React，测试可以直接调。
 */

// ---------- 日期 ----------

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;

export interface YearMonthDay {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

const pad = (value: number): string => String(value).padStart(2, '0');

/** 「YYYY-MM-DD」→ 年月日；写得不合规或不是真实的日子（2 月 30 日）返回 `undefined`。 */
export function parseDate(text: string): YearMonthDay | undefined {
  const match = DATE.exec(text.trim());
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  )
    return undefined;
  return { year, month, day };
}

/** 今天的「YYYY-MM-DD」（本机时区）。 */
export function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** 带时区的 ISO 时间串 → 本机时区的「YYYY-MM-DD」；地址栏里的创建时间筛选用它回填。 */
export function dateFromIso(iso: string): string | undefined {
  if (!iso) return undefined;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return undefined;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const localDay = ({ year, month, day }: YearMonthDay): Date =>
  new Date(year, month - 1, day);

/** 这一天零点，带时区的 ISO 时间串。 */
export function dayStart(day: YearMonthDay): string {
  return localDay(day).toISOString();
}

/** 这一天的最后一毫秒：端点的 `to` 含端点。 */
export function dayEnd(day: YearMonthDay): string {
  return new Date(localDay(day).getTime() + 86_400_000 - 1).toISOString();
}

// ---------- 数量与金额 ----------

/** 数量与单价下限 0、最多四位小数：服务端 validateLines 拒负价，列是 decimal(18,4)。 */
export function parseDecimal(text: string): number | undefined {
  return parseNumber(text, { min: 0, decimals: 4 });
}

/** 金额按四位小数取舍，页面上的行金额与合计才对得上。 */
export const round4 = (value: number): number =>
  Math.round(value * 10_000) / 10_000;

interface Priced {
  readonly qty: number;
  readonly price?: number | null;
}

/** 一行的金额 = 数量 × 单价；没填单价就是 `undefined`。 */
export function lineAmount(line: Priced): number | undefined {
  return line.price === null || line.price === undefined
    ? undefined
    : round4(line.qty * line.price);
}

/** 合计金额：每一行都填了单价才算得出来，否则 `undefined`（页面不画合计行）。 */
export function orderTotal(lines: readonly Priced[]): number | undefined {
  let total = 0;
  for (const line of lines) {
    const amount = lineAmount(line);
    if (amount === undefined) return undefined;
    total += amount;
  }
  return round4(total);
}

/** 小修片 A 第 1 条：有行填了单价但没填税率，金额算不出来；0 是已填。 */
export function hasPriceWithoutTaxRate(
  lines: readonly {
    readonly price?: string | number | null;
    readonly taxRate?: string | number | null;
  }[],
): boolean {
  const filled = (value: string | number | null | undefined): boolean =>
    value !== null &&
    value !== undefined &&
    (typeof value !== 'string' || value.trim() !== '');
  return lines.some((line) => filled(line.price) && !filled(line.taxRate));
}

/** 数量与单价：最多四位小数，不带多余的四舍五入。 */
export function formatNumber(
  value: number,
  locale: string,
  minimumFractionDigits = 0,
): string {
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits,
    maximumFractionDigits: 4,
  }).format(value);
}

/**
 * 金额：至少两位小数，带货币符号。与 `orderDocs.money` 的 `¥{{amount}}` 是同一种写法；
 * 数量与百分比请用 `formatNumber`，它不带货币符号。
 */
export const formatAmount = (value: number, locale: string): string =>
  `¥${formatNumber(value, locale, 2)}`;

export function formatDateTime(iso: string, locale: string): string {
  return dateTimeText(iso, locale);
}

/** A2-F01：详情 / 评审面板按订单行的库存满足情况判断是否写明「按全部仓库」。 */
export function isAllWarehouses(
  lines: readonly { readonly stockSatisfaction?: StockSatisfaction }[],
): boolean {
  return lines.some((line) => line.stockSatisfaction?.scope === 'all');
}

/** A2-F01：客户端按 itemId 数本单行数，同一物料多行时显示合并计算提示；服务端不加键。 */
export function countItemLines(
  lines: readonly { readonly itemId: string }[],
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const line of lines) {
    counts.set(line.itemId, (counts.get(line.itemId) ?? 0) + 1);
  }
  return counts;
}

// ---------- 新建与编辑的表单 ----------

/** 明细行在表单里的样子：数量与单价先留成文字，提交时才换算与校验。 */
export interface LineDraft {
  /** 页面自己发的键，不是明细的 id。 */
  readonly key: string;
  readonly itemId: string;
  /** R-135：报价单待定行的品名说明；销售 / 采购订单不用这个键。 */
  readonly pendingItemName?: string;
  readonly qty: string;
  /** 含税单价（端点上仍叫 `price`）。 */
  readonly price: string;
  readonly deliveryDate: string;
  readonly taxRate: string;
  readonly taxExcludedPrice: string;
  readonly note: string;
  /** RS-SAL-005：单位关系 / 基本单位数量 / 辅助单位；只记录，不参与数量与金额。
   *  报价单明细复用这个类型但本片不加列，所以三个键可缺省。 */
  readonly unitRelation?: string;
  readonly baseQty?: string;
  readonly auxUnit?: string;
}

export interface OrderFormValues {
  readonly partnerId: string;
  readonly orderDate: string;
  readonly remark: string;
  readonly lines: readonly LineDraft[];
  // 波 0 加片：金额由服务端算，表单只录原始输入与回显服务端算出的值。
  readonly warehouseId: string;
  readonly contactName: string;
  readonly contactPhone: string;
  readonly deliveryAddress: string;
  readonly settlementCode: string;
  readonly projectCode: string;
  readonly customerOrderNo: string;
  readonly handlerUserId: string;
  readonly discountAmount: string;
  /** RS-SAL-004：销售方字典码；采购订单不显示也不发送。 */
  readonly salesPartyCode: string;
  /** RS-PUR-023：采购订单绑定的上游销售订单 id；销售订单不显示也不发送。 */
  readonly upstreamSalesOrderId: string;
  readonly fileIds: readonly string[];
  /** 端点回过加片的键才在编辑时送 null 清空；老单据不夹带新键，保持旧请求形状。 */
  readonly hasAddons: boolean;
}

export const emptyOrderForm = (): OrderFormValues => ({
  partnerId: '',
  orderDate: today(),
  remark: '',
  lines: [],
  warehouseId: '',
  contactName: '',
  contactPhone: '',
  deliveryAddress: '',
  settlementCode: '',
  projectCode: '',
  customerOrderNo: '',
  handlerUserId: '',
  discountAmount: '',
  salesPartyCode: '',
  upstreamSalesOrderId: '',
  fileIds: [],
  hasAddons: false,
});

export const newLine = (defaultTaxRate = ''): LineDraft => ({
  key: `new-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  itemId: '',
  qty: '',
  price: '',
  deliveryDate: '',
  taxRate: defaultTaxRate,
  taxExcludedPrice: '',
  note: '',
  unitRelation: '',
  baseQty: '',
  auxUnit: '',
});

/** 小修片 A 第 1 条：只补空税率的行，已有税率不动；字典还没加载时默认档是空串，原样返回。 */
export function withDefaultTaxRate(
  lines: readonly LineDraft[],
  defaultTaxRate: string,
): readonly LineDraft[] {
  if (defaultTaxRate === '') return lines;
  if (!lines.some((line) => line.taxRate.trim() === '')) return lines;
  return lines.map((line) =>
    line.taxRate.trim() === '' ? { ...line, taxRate: defaultTaxRate } : line,
  );
}

export const orderFormOf = (order: Order, defaultTaxRate = ''): OrderFormValues => ({
  partnerId: order.partnerId,
  orderDate: order.orderDate,
  remark: order.remark,
  lines: order.lines.map((line) => ({
    key: line.id,
    itemId: line.itemId,
    qty: String(line.qty),
    price: line.price === null || line.price === undefined ? '' : String(line.price),
    deliveryDate: line.deliveryDate ?? '',
    taxRate:
      line.taxRate === null || line.taxRate === undefined
        ? (order.purchaseRequestId && defaultTaxRate !== '' ? defaultTaxRate : '')
        : String(line.taxRate),
    taxExcludedPrice:
      line.taxExcludedPrice === null || line.taxExcludedPrice === undefined
        ? ''
        : String(line.taxExcludedPrice),
    note: line.note ?? '',
    unitRelation: line.unitRelation ?? '',
    baseQty:
      line.baseQty === null || line.baseQty === undefined ? '' : String(line.baseQty),
    auxUnit: line.auxUnit ?? '',
  })),
  warehouseId: order.warehouseId ?? '',
  contactName: order.contactName ?? '',
  contactPhone: order.contactPhone ?? '',
  deliveryAddress: order.deliveryAddress ?? '',
  settlementCode: order.settlementCode ?? '',
  projectCode: order.projectCode ?? '',
  customerOrderNo: order.customerOrderNo ?? '',
  handlerUserId: order.handlerUserId ?? '',
  discountAmount:
    order.discountAmount === null || order.discountAmount === undefined
      ? ''
      : String(order.discountAmount),
  salesPartyCode: order.salesPartyCode ?? '',
  upstreamSalesOrderId: order.upstreamSalesOrderId ?? '',
  fileIds: (order.files ?? []).map((file) => file.id),
  hasAddons:
    order.warehouseId !== undefined ||
    order.contactName !== undefined ||
    order.settlementCode !== undefined ||
    order.projectCode !== undefined ||
    order.discountAmount !== undefined ||
    order.salesPartyCode !== undefined ||
    order.upstreamSalesOrderId !== undefined ||
    order.lines.some((line) => line.taxRate !== undefined) ||
    order.lines.some(
      (line) =>
        line.unitRelation !== undefined ||
        line.baseQty !== undefined ||
        line.auxUnit !== undefined,
    ) ||
    (order.files?.length ?? 0) > 0,
});

/** 草稿与提交共用的行格式检查：类型、数值范围、长度（草稿也挡「存不了」的这些）。 */
function lineFormatErrors(
  line: LineDraft,
  errors: Record<string, string | undefined>,
  t: Translate,
): void {
  if (
    line.price.trim() &&
    parseNumber(line.price, { min: 0, decimals: 4 }) === undefined
  )
    errors[`price-${line.key}`] = t('orderDocs.errors.priceInvalid');
  if ((line.deliveryDate ?? '').trim() && !parseDate(line.deliveryDate ?? ''))
    errors[`deliveryDate-${line.key}`] = t('orderDocs.errors.dateInvalid');
  if ((line.taxRate ?? '').trim()) {
    const rate = parseDecimal(line.taxRate ?? '');
    if (rate === undefined || rate < 0 || rate > 100)
      errors[`taxRate-${line.key}`] = t('orderDocs.errors.taxRateInvalid');
  }
  if (
    (line.taxExcludedPrice ?? '').trim() &&
    parseNumber(line.taxExcludedPrice ?? '', { min: 0, decimals: 4 }) === undefined
  )
    errors[`taxExcludedPrice-${line.key}`] = t('orderDocs.errors.priceInvalid');
  if ([...(line.note ?? '').trim()].length > 500)
    errors[`note-${line.key}`] = t('orderDocs.errors.noteTooLong');
  if ([...(line.unitRelation ?? '').trim()].length > 32)
    errors[`unitRelation-${line.key}`] = t('orderDocs.errors.auxUnitTooLong');
  if ([...(line.auxUnit ?? '').trim()].length > 32)
    errors[`auxUnit-${line.key}`] = t('orderDocs.errors.auxUnitTooLong');
  if (
    (line.baseQty ?? '').trim() &&
    parseNumber(line.baseQty ?? '', { min: 0, decimals: 4 }) === undefined
  )
    errors[`baseQty-${line.key}`] = t('orderDocs.errors.priceInvalid');
}

/**
 * 草稿校验：只挡「存不了」的字段类型 / 长度 / 日期格式 / 数值范围 / 重复物料。
 * 不查往来单位必填、明细必填、物料必填、数量必填或大于 0；数量 0 允许保存。
 */
export function validateOrderDraft(
  values: OrderFormValues,
  partnerLabel: string,
  t: Translate,
): FieldErrors {
  void partnerLabel;
  const errors: Record<string, string | undefined> = {};
  if (!values.orderDate.trim())
    errors.orderDate = t('orderDocs.errors.dateRequired');
  else if (!parseDate(values.orderDate))
    errors.orderDate = t('orderDocs.errors.dateInvalid');
  const uses = new Map<string, number>();
  for (const line of values.lines) {
    if (line.itemId.trim())
      uses.set(line.itemId, (uses.get(line.itemId) ?? 0) + 1);
  }
  for (const line of values.lines) {
    if (line.itemId.trim() && (uses.get(line.itemId) ?? 0) > 1)
      errors[`item-${line.key}`] = t('orderDocs.errors.itemDuplicated');
    if (line.qty.trim()) {
      const qty = parseDecimal(line.qty);
      if (qty === undefined)
        errors[`qty-${line.key}`] = t('orderDocs.errors.qtyInvalid');
    }
    lineFormatErrors(line, errors, t);
  }
  if ((values.discountAmount ?? '').trim()) {
    const discount = parseDecimal(values.discountAmount ?? '');
    if (discount === undefined)
      errors.discountAmount = t('orderDocs.errors.priceInvalid');
  }
  return errors;
}

/** 提交全量校验：往来单位与明细必填、每行物料必填且数量 > 0；其余规则与草稿一致。 */
export function validateOrderForSubmit(
  values: OrderFormValues,
  partnerLabel: string,
  t: Translate,
): FieldErrors {
  const errors: Record<string, string | undefined> = {};
  if (!values.partnerId)
    errors.partnerId = t('orderDocs.errors.partnerRequired', {
      partner: partnerLabel,
    });
  if (!values.orderDate.trim())
    errors.orderDate = t('orderDocs.errors.dateRequired');
  else if (!parseDate(values.orderDate))
    errors.orderDate = t('orderDocs.errors.dateInvalid');
  if (values.lines.length === 0)
    errors.lines = t('orderDocs.errors.linesRequired');
  const uses = new Map<string, number>();
  for (const line of values.lines) {
    if (line.itemId.trim())
      uses.set(line.itemId, (uses.get(line.itemId) ?? 0) + 1);
  }
  for (const line of values.lines) {
    if (!line.itemId.trim())
      errors[`item-${line.key}`] = t('orderDocs.errors.itemRequired');
    else if ((uses.get(line.itemId) ?? 0) > 1)
      errors[`item-${line.key}`] = t('orderDocs.errors.itemDuplicated');
    if (!line.qty.trim())
      errors[`qty-${line.key}`] = t('orderDocs.errors.qtyRequired');
    else {
      const qty = parseDecimal(line.qty);
      if (qty === undefined || qty <= 0)
        errors[`qty-${line.key}`] = t('orderDocs.errors.qtyInvalid');
    }
    lineFormatErrors(line, errors, t);
  }
  if ((values.discountAmount ?? '').trim()) {
    const discount = parseDecimal(values.discountAmount ?? '');
    if (discount === undefined)
      errors.discountAmount = t('orderDocs.errors.priceInvalid');
  }
  return errors;
}

/**
 * 详情页提交前的本地结构检查：往来单位、至少一行、每行数量 > 0、无重复物料。
 * 只做结构检查，服务端仍是权威；返回缺项提示列表（空数组表示结构齐全）。
 */
export function validateOrderStructure(
  order: {
    readonly partnerId: string;
    readonly lines: readonly {
      readonly itemId: string;
      readonly qty: number;
    }[];
  },
  partnerLabel: string,
  t: Translate,
): readonly string[] {
  const issues: string[] = [];
  if (!order.partnerId)
    issues.push(t('orderDocs.errors.partnerRequired', { partner: partnerLabel }));
  if (order.lines.length === 0)
    issues.push(t('orderDocs.errors.linesRequired'));
  const seen = new Set<string>();
  const duplicated = new Set<string>();
  for (const line of order.lines) {
    if (!(Number(line.qty) > 0)) issues.push(t('orderDocs.errors.qtyInvalid'));
    if (line.itemId.trim()) {
      if (seen.has(line.itemId)) duplicated.add(line.itemId);
      seen.add(line.itemId);
    }
  }
  if (duplicated.size > 0) issues.push(t('orderDocs.errors.itemDuplicated'));
  return issues;
}

/** 空串在新建时不带这个键（端点存成 null），端点回过加片的编辑送 null 以便清空。 */
function text(value: string, clear: boolean): string | null | undefined {
  const trimmed = (value ?? '').trim();
  if (trimmed) return trimmed;
  return clear ? null : undefined;
}

const numberOrUndefined = (
  textValue: string,
  options: { readonly min?: number; readonly decimals?: number } = {},
): number | undefined => parseNumber(textValue, options);

/** 发给端点的形状；金额与合计一律不在这里算，交给服务端。 */
export function orderInputOf(
  values: OrderFormValues,
  editing = false,
): CreateOrderInput {
  const clear = values.hasAddons;
  const partner = (values.partnerId ?? '').trim();
  const discount =
    (values.discountAmount ?? '').trim() === ''
      ? undefined
      : numberOrUndefined(values.discountAmount ?? '', { min: 0, decimals: 4 });
  return {
    ...(partner !== ''
      ? { partnerId: partner }
      : editing
        ? { partnerId: null }
        : {}),
    orderDate: values.orderDate.trim(),
    remark: values.remark.trim(),
    warehouseId: text(values.warehouseId ?? '', clear),
    contactName: text(values.contactName ?? '', clear),
    contactPhone: text(values.contactPhone ?? '', clear),
    deliveryAddress: text(values.deliveryAddress ?? '', clear),
    settlementCode: text(values.settlementCode ?? '', clear),
    projectCode: text(values.projectCode ?? '', clear),
    customerOrderNo: text(values.customerOrderNo ?? '', clear),
    handlerUserId: text(values.handlerUserId ?? '', clear),
    salesPartyCode: text(values.salesPartyCode ?? '', clear),
    upstreamSalesOrderId: text(values.upstreamSalesOrderId ?? '', clear),
    ...(discount === undefined ? {} : { discountAmount: discount }),
    ...(clear || (values.fileIds?.length ?? 0) > 0 ? { fileIds: values.fileIds ?? [] } : {}),
    lines: values.lines
      .filter((line) => line.itemId.trim() !== '')
      .map((line) => {
        const price = line.price.trim()
          ? numberOrUndefined(line.price, { min: 0, decimals: 4 })
          : undefined;
        const taxRate = (line.taxRate ?? '').trim()
          ? numberOrUndefined(line.taxRate ?? '', { min: 0, decimals: 4 })
          : undefined;
        const taxExcludedPrice =
          (line.taxRate ?? '').trim() && (line.taxExcludedPrice ?? '').trim()
            ? numberOrUndefined(line.taxExcludedPrice ?? '', { min: 0, decimals: 4 })
            : undefined;
        const baseQty = (line.baseQty ?? '').trim()
          ? numberOrUndefined(line.baseQty ?? '', { min: 0, decimals: 4 })
          : undefined;
        return {
          itemId: line.itemId.trim(),
          qty: line.qty.trim() === '' ? 0 : Number(line.qty),
          ...(price === undefined ? {} : { price }),
          ...((line.deliveryDate ?? '').trim()
            ? { deliveryDate: (line.deliveryDate ?? '').trim() }
            : clear ? { deliveryDate: null } : {}),
          ...(taxRate === undefined
            ? clear ? { taxRate: null } : {}
            : { taxRate }),
          ...(taxExcludedPrice === undefined
            ? clear ? { taxExcludedPrice: null } : {}
            : { taxExcludedPrice }),
          ...((line.note ?? '').trim() || clear ? { note: (line.note ?? '').trim() || null } : {}),
          ...((line.unitRelation ?? '').trim()
            ? { unitRelation: (line.unitRelation ?? '').trim() }
            : clear ? { unitRelation: null } : {}),
          ...(baseQty === undefined
            ? clear ? { baseQty: null } : {}
            : { baseQty }),
          ...((line.auxUnit ?? '').trim()
            ? { auxUnit: (line.auxUnit ?? '').trim() }
            : clear ? { auxUnit: null } : {}),
        };
      }),
  };
}

/** 服务端的规则码落到哪一项下面；提示用服务端翻好的那句话。 */
export function orderFieldErrors(
  error: unknown,
  lines?: readonly { readonly key: string }[],
  t?: Translate,
): FieldErrors {
  if (!(error instanceof ApiClientError)) return {};
  const message = serverMessage(error);
  const positioned = lineFieldErrors(
    error,
    message,
    ({ line, field }) => {
      const key = lines?.[line - 1]?.key;
      return key === undefined ? undefined : `${field}-${key}`;
    },
    t,
  );
  if (positioned !== undefined) return positioned;
  switch (error.reason) {
    case 'ORDER_PARTNER_REQUIRED':
      return { partnerId: message ?? t?.('orders.errors.partnerRequired') };
    case 'ORDER_LINES_REQUIRED':
      return { lines: message ?? t?.('orders.errors.linesRequired') };
    case 'PARTNER_NOT_FOUND':
    case 'PARTNER_NOT_SUPPLIER':
    case 'PARTNER_NOT_CUSTOMER':
    case 'PARTNER_INACTIVE':
      return { partnerId: message };
    case 'WAREHOUSE_NOT_FOUND':
    case 'WAREHOUSE_INACTIVE':
      return { warehouseId: message };
    case 'ORDER_LINE_PRICE_INVALID':
    case 'ORDER_DISCOUNT_INVALID':
      return { lines: message };
    case 'ORDER_PERSON_INVALID':
    case 'ORDER_HANDLER_NOT_SELF':
      return { handlerUserId: message };
    case 'ORDER_DICT_CODE_INVALID':
      return { settlementCode: message, projectCode: message };
    case 'FILE_NOT_FOUND':
    case 'FILE_UNAVAILABLE':
    case 'FILE_TOO_MANY':
      return { fileIds: message };
    case 'ITEM_NOT_FOUND':
    case 'ITEM_INACTIVE':
    case 'ORDER_LINE_INVALID':
    case 'ORDER_LINE_DUPLICATED':
    case 'ORDER_LINES_ALREADY_ISSUED':
    case 'ORDER_QTY_EXCEEDS_REMAINING':
      // 端点不说错在哪一行，标在明细这一节下面。
      return { lines: message };
    default:
      return {};
  }
}

// ---------- 生成入库单 / 出库单 ----------

export interface ReceiptFormValues {
  readonly warehouseId: string;
  /** 明细 id → 本次数量的文字。 */
  readonly quantities: Readonly<Record<string, string>>;
}

/** 每一行的本次数量默认就是未到货（未发货）数量；已经生成完的行不列。 */
export function receiptFormOf(order: Order): ReceiptFormValues {
  return {
    warehouseId: '',
    quantities: Object.fromEntries(
      order.lines
        .filter((line) => line.remainingQty > 0)
        .map((line) => [line.id, String(line.remainingQty)]),
    ),
  };
}

export function validateReceipt(
  values: ReceiptFormValues,
  order: Order,
  doneWord: string,
  t: Translate,
): FieldErrors {
  const errors: Record<string, string | undefined> = {};
  if (!values.warehouseId)
    errors.warehouseId = t('orderDocs.errors.warehouseRequired');
  const remaining = new Map(
    order.lines.map((line) => [line.id, line.remainingQty] as const),
  );
  let any = false;
  for (const [lineId, text] of Object.entries(values.quantities)) {
    // 留空的行不参与本次生成，也不该在它下面画红字；全空时只报「至少一行」。
    if (!text.trim()) continue;
    // min:0 让负数与超小数位都返回 undefined，红字落在这行的数量框下面。
    const qty = parseNumber(text, { min: 0, decimals: 4 });
    if (qty === undefined) {
      errors[`qty-${lineId}`] = t('orderDocs.errors.receiptInvalid');
      continue;
    }
    if (qty > 0) any = true;
    if (qty > (remaining.get(lineId) ?? 0))
      errors[`qty-${lineId}`] = t('orderDocs.errors.receiptExceeds', {
        done: doneWord,
      });
  }
  if (!any) errors.receipt = t('orderDocs.errors.receiptRequired');
  return errors;
}

/** 留 0 的行不生成。 */
export function receiptInputOf(values: ReceiptFormValues): MakeDocumentInput {
  return {
    warehouseId: values.warehouseId,
    lines: Object.entries(values.quantities)
      .filter(([, text]) => (parseDecimal(text) ?? 0) > 0)
      .map(([lineId, text]) => ({ lineId, qty: Number(text) })),
  };
}

/**
 * `ORDER_QTY_EXCEEDS_REMAINING`：把服务端那句话标到超出的那一行的数量下面（设计第七节第 4 步）。
 * 端点不说错在哪一行：页面上先找填得比未到货数量大的那一行，找不到（是别人刚生成了）就标在第一行。
 */
export function receiptFieldErrors(
  error: unknown,
  values: ReceiptFormValues,
  order: Order,
): FieldErrors {
  if (!(error instanceof ApiClientError)) return {};
  const message = serverMessage(error);
  switch (error.reason) {
    case 'WAREHOUSE_NOT_FOUND':
    case 'WAREHOUSE_INACTIVE':
      return { warehouseId: message };
    case 'ORDER_QTY_EXCEEDS_REMAINING': {
      const over = order.lines.find((line) => {
        const typed = parseDecimal(values.quantities[line.id] ?? '');
        return typed !== undefined && typed > line.remainingQty;
      });
      const key = over?.id ?? order.lines[0]?.id;
      return key === undefined
        ? { receipt: message }
        : { [`qty-${key}`]: message };
    }
    case 'ORDER_LINES_ALREADY_ISSUED':
    case 'ORDER_NOT_ISSUABLE':
    case 'ORDER_LINE_INVALID':
      return { receipt: message };
    default:
      return {};
  }
}

/** 详情里明细的金额按这一行算。 */
export const amountOf = (line: OrderLine): number | undefined =>
  lineAmount(line);
