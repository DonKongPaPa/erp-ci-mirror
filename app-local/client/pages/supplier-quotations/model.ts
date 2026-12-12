import { ApiClientError } from '@nocobase/app-client';

import type { FieldErrors } from '#components/erp/form-dialog';
import { serverMessage, type Translate } from '#components/erp/messages';

import type { CreateQuotationInput, UpdateQuotationInput } from './client.js';

/**
 * R-071 条目 10 / R-015：供应商报价新建弹窗的表单模型。
 * 服务端规则（422 规则码）与本地校验同一口径：供应商 / 物品必填、日期要完整、
 * 含税单价非负且最多四位小数、有效期止不早于起。
 */
export interface QuotationFormValues {
  readonly supplierId: string;
  readonly itemId: string;
  readonly quoteMethod: string;
  readonly quoteDate: string;
  readonly validFrom: string;
  readonly validUntil: string;
  readonly price: string;
  readonly remark: string;
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

/** 上海时区的今天，YYYY-MM-DD（报价日期的默认值口径与服务端一致）。 */
export const shanghaiToday = (): string =>
  new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

export const emptyQuotationForm = (
  supplierId = '',
  today = shanghaiToday(),
): QuotationFormValues => ({
  supplierId,
  itemId: '',
  quoteMethod: '',
  quoteDate: today,
  validFrom: '',
  validUntil: '',
  price: '',
  remark: '',
});

export const validateQuotation = (
  values: QuotationFormValues,
  t: Translate,
): FieldErrors => {
  const errors: Record<string, string | undefined> = {};
  if (values.supplierId === '') errors.supplierId = t('erp.form.required');
  if (values.itemId === '') errors.itemId = t('erp.form.required');
  if (values.quoteDate === '' || !DAY_PATTERN.test(values.quoteDate)) {
    errors.quoteDate = t('supplierQuotations.errors.dateInvalid');
  }
  if (values.validFrom !== '' && !DAY_PATTERN.test(values.validFrom)) {
    errors.validFrom = t('supplierQuotations.errors.dateInvalid');
  }
  if (values.validUntil !== '' && !DAY_PATTERN.test(values.validUntil)) {
    errors.validUntil = t('supplierQuotations.errors.dateInvalid');
  }
  if (
    values.validFrom !== '' && values.validUntil !== '' &&
    DAY_PATTERN.test(values.validFrom) && DAY_PATTERN.test(values.validUntil) &&
    values.validUntil < values.validFrom
  ) {
    errors.validUntil = t('supplierQuotations.errors.dateOrder');
  }
  const price = Number(values.price);
  if (values.price.trim() === '' || !Number.isFinite(price) || price < 0) {
    errors.price = t('supplierQuotations.errors.priceRequired');
  } else {
    const scaled = price * 10_000;
    if (Math.abs(scaled - Math.round(scaled)) > 1e-6) {
      errors.price = t('supplierQuotations.errors.priceDecimals');
    }
  }
  return errors;
};

const optionalDay = (value: string): string | null => {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

const optionalText = (value: string): string | null => {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

export const createInputOf = (values: QuotationFormValues): CreateQuotationInput => ({
  supplierId: values.supplierId,
  itemId: values.itemId,
  quoteMethod: optionalText(values.quoteMethod),
  quoteDate: values.quoteDate,
  validFrom: optionalDay(values.validFrom),
  validUntil: optionalDay(values.validUntil),
  taxIncludedPrice: Number(values.price),
  remark: optionalText(values.remark),
});

export const updateInputOf = (
  values: QuotationFormValues,
  original: { readonly sourceKey: string | null },
): UpdateQuotationInput => ({
  sourceKey: original.sourceKey,
  itemId: values.itemId,
  quoteMethod: optionalText(values.quoteMethod),
  quoteDate: values.quoteDate,
  validFrom: optionalDay(values.validFrom),
  validUntil: optionalDay(values.validUntil),
  taxIncludedPrice: Number(values.price),
  remark: optionalText(values.remark),
});

/** 服务端的规则码落到哪一项下面；提示用服务端翻好的那句话。 */
export function quotationFieldErrors(error: unknown): FieldErrors {
  if (!(error instanceof ApiClientError)) return {};
  switch (error.reason) {
    case 'QUOTATION_SUPPLIER_INVALID':
      return { supplierId: serverMessage(error) };
    case 'ITEM_NOT_FOUND':
    case 'ITEM_INACTIVE':
      return { itemId: serverMessage(error) };
    case 'QUOTATION_DATE_INVALID':
      return { validUntil: serverMessage(error) };
    case 'QUOTATION_PRICE_INVALID':
      return { price: serverMessage(error) };
    case 'QUOTATION_NOT_ACTIVE':
    case 'QUOTATION_FILE_INVALID':
    case 'QUOTATION_INVALID':
      return { remark: serverMessage(error) };
    default:
      return {};
  }
}
