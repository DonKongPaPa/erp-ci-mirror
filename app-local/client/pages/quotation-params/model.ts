import { ApiClientError } from '@nocobase/app-client';

import type { FieldErrors } from '#components/erp/form-dialog';
import { serverMessage, type Translate } from '#components/erp/messages';

import type {
  CreateParamBody,
  QuotationInputMode,
  QuotationParam,
  UpdateParamBody,
} from './client.js';

const NAME_MAX = 128;
const UNIT_MAX = 32;

const lengthOf = (text: string): number => [...text].length;

export interface ParamFormValues {
  readonly name: string;
  readonly unit: string;
  readonly inputMode: QuotationInputMode;
  /** 字符串，空表示没有值；提交时转成数字或 null。 */
  readonly minValue: string;
  readonly maxValue: string;
}

export const EMPTY_PARAM_FORM: ParamFormValues = {
  name: '',
  unit: '',
  inputMode: 'manual',
  minValue: '',
  maxValue: '',
};

export const paramFormOf = (param: QuotationParam): ParamFormValues => ({
  name: param.name,
  unit: param.unit,
  inputMode: param.inputMode,
  minValue: param.minValue === null ? '' : String(param.minValue),
  maxValue: param.maxValue === null ? '' : String(param.maxValue),
});

const DECIMAL = /^-?\d+(?:\.\d{1,4})?$/u;

/** 四位小数的数值：空串是「没有值」；格式或位数不对返回 undefined。 */
export function parseBound(text: string): number | null | undefined {
  const value = text.trim();
  if (!value) return null;
  if (!DECIMAL.test(value)) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

/** 新建：空的最小 / 最大值不带键（服务端落 null）。 */
export function paramCreateInput(values: ParamFormValues): CreateParamBody {
  const minValue = parseBound(values.minValue);
  const maxValue = parseBound(values.maxValue);
  return {
    name: values.name.trim(),
    unit: values.unit.trim(),
    inputMode: values.inputMode,
    ...(minValue === null || minValue === undefined ? {} : { minValue }),
    ...(maxValue === null || maxValue === undefined ? {} : { maxValue }),
  };
}

/** 编辑：清空用 null；名称与单位一并带回，保存整份可编辑字段。 */
export function paramUpdateInput(values: ParamFormValues): UpdateParamBody {
  return {
    name: values.name.trim(),
    unit: values.unit.trim(),
    inputMode: values.inputMode,
    minValue: parseBound(values.minValue) ?? null,
    maxValue: parseBound(values.maxValue) ?? null,
  };
}

/** 提交时才校验：名称与单位必填；两个值各最多四位小数，最小不大于最大。 */
export function validateParam(values: ParamFormValues, t: Translate): FieldErrors {
  const errors: Record<string, string | undefined> = {};
  const name = values.name.trim();
  if (!name) errors.name = t('erp.form.required');
  else if (lengthOf(name) > NAME_MAX)
    errors.name = t('quotationParams.errors.invalidName', { max: NAME_MAX });
  const unit = values.unit.trim();
  if (!unit) errors.unit = t('erp.form.required');
  else if (lengthOf(unit) > UNIT_MAX)
    errors.unit = t('quotationParams.errors.invalidUnit', { max: UNIT_MAX });
  const min = parseBound(values.minValue);
  const max = parseBound(values.maxValue);
  if (min === undefined)
    errors.minValue = t('quotationParams.errors.invalidNumber');
  if (max === undefined)
    errors.maxValue = t('quotationParams.errors.invalidNumber');
  if (min !== undefined && min !== null && max !== undefined && max !== null && min > max)
    errors.maxValue = t('quotationParams.errors.invalidRange');
  return errors;
}

/** 服务端的规则码落到哪一项下面；提示用服务端翻好的那句话。 */
export function paramFieldErrors(error: unknown): FieldErrors {
  if (!(error instanceof ApiClientError)) return {};
  switch (error.reason) {
    case 'QUOTATION_PARAM_NAME_TAKEN':
      return { name: serverMessage(error) };
    case 'QUOTATION_PARAM_RANGE_INVALID':
      return { maxValue: serverMessage(error) };
    default:
      return {};
  }
}
