import { ApiClientError } from '@nocobase/app-client';

import type { FieldErrors } from '#components/erp/form-dialog';
import { serverMessage, type Translate } from '#components/erp/messages';

import type {
  CreateFormulaBody,
  QuotationFormula,
  UpdateFormulaBody,
} from './client.js';

const NAME_MAX = 128;
const RESULT_CODE_MAX = 32;
const DECIMAL_PLACES_MAX = 8;
const EXPRESSION_MAX = 4000;
const REMARK_MAX = 1000;

const lengthOf = (text: string): number => [...text].length;
const optional = (text: string): string | null => {
  const value = text.trim();
  return value ? value : null;
};

export interface FormulaFormValues {
  readonly name: string;
  /** 物品可选；空串表示不绑定物品。 */
  readonly itemId: string;
  readonly resultCode: string;
  readonly decimalPlaces: string;
  readonly expression: string;
  readonly remark: string;
  readonly fileIds: readonly string[];
}

export const EMPTY_FORMULA_FORM: FormulaFormValues = {
  name: '',
  itemId: '',
  resultCode: '',
  decimalPlaces: '',
  expression: '',
  remark: '',
  fileIds: [],
};

export const formulaFormOf = (formula: QuotationFormula): FormulaFormValues => ({
  name: formula.name,
  itemId: formula.itemId ?? '',
  resultCode: formula.resultCode,
  decimalPlaces: formula.decimalPlaces,
  expression: formula.expression ?? '',
  remark: formula.remark ?? '',
  fileIds: formula.files.map((file) => file.id),
});

export function formulaCreateInput(values: FormulaFormValues): CreateFormulaBody {
  const itemId = values.itemId.trim();
  return {
    name: values.name.trim(),
    ...(itemId ? { itemId } : {}),
    resultCode: values.resultCode.trim(),
    decimalPlaces: values.decimalPlaces.trim(),
    expression: optional(values.expression),
    remark: optional(values.remark),
    fileIds: [...values.fileIds],
  };
}

export function formulaUpdateInput(values: FormulaFormValues): UpdateFormulaBody {
  const itemId = values.itemId.trim();
  return {
    name: values.name.trim(),
    itemId: itemId ? itemId : null,
    resultCode: values.resultCode.trim(),
    decimalPlaces: values.decimalPlaces.trim(),
    expression: optional(values.expression),
    remark: optional(values.remark),
    fileIds: [...values.fileIds],
  };
}

/** 提交时才校验：名称、计算结果、小数位数必填；备注与公式文本不超长。 */
export function validateFormula(
  values: FormulaFormValues,
  t: Translate,
): FieldErrors {
  const errors: Record<string, string | undefined> = {};
  const name = values.name.trim();
  if (!name) errors.name = t('erp.form.required');
  else if (lengthOf(name) > NAME_MAX)
    errors.name = t('quotationFormulas.errors.invalidName', { max: NAME_MAX });
  const resultCode = values.resultCode.trim();
  if (!resultCode) errors.resultCode = t('erp.form.required');
  else if (lengthOf(resultCode) > RESULT_CODE_MAX)
    errors.resultCode = t('quotationFormulas.errors.invalidResultCode', {
      max: RESULT_CODE_MAX,
    });
  const decimalPlaces = values.decimalPlaces.trim();
  if (!decimalPlaces) errors.decimalPlaces = t('erp.form.required');
  else if (lengthOf(decimalPlaces) > DECIMAL_PLACES_MAX)
    errors.decimalPlaces = t('quotationFormulas.errors.invalidDecimalPlaces', {
      max: DECIMAL_PLACES_MAX,
    });
  if (lengthOf(values.expression) > EXPRESSION_MAX)
    errors.expression = t('quotationFormulas.errors.invalidExpression', {
      max: EXPRESSION_MAX,
    });
  if (lengthOf(values.remark) > REMARK_MAX)
    errors.remark = t('quotationFormulas.errors.invalidRemark', { max: REMARK_MAX });
  return errors;
}

/** 服务端的规则码落到哪一项下面；提示用服务端翻好的那句话。 */
export function formulaFieldErrors(error: unknown): FieldErrors {
  if (!(error instanceof ApiClientError)) return {};
  switch (error.reason) {
    case 'QUOTATION_FORMULA_ITEM_INVALID':
      return { itemId: serverMessage(error) };
    default:
      return {};
  }
}
