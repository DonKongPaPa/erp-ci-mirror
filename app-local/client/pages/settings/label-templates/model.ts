import type { FieldErrors } from '#components/erp/form-dialog';
import {
  LABEL_FIELD_KEYS,
  LABEL_FONT_SIZES,
  type LabelFieldKey,
  type LabelFontSize,
  type LabelTemplate,
} from '#lib/label-templates';

import type { LabelTemplateInput } from './client.js';

export interface LabelTemplateFormValues {
  readonly name: string;
  readonly width: string;
  readonly height: string;
  readonly fields: readonly LabelFieldKey[];
  readonly fontSize: LabelFontSize;
  readonly isDefault: boolean;
}

export const EMPTY_LABEL_TEMPLATE_FORM: LabelTemplateFormValues = {
  name: '',
  width: '100',
  height: '50',
  fields: ['itemCode', 'itemName'],
  fontSize: 'medium',
  isDefault: false,
};

export const LABEL_SIZE_MIN = 10;
export const LABEL_SIZE_MAX = 300;

export interface LabelTemplateFormMessages {
  readonly nameRequired: string;
  readonly sizeInvalid: string;
  readonly fieldsInvalid: string;
}

const sizeOf = (value: string): number | undefined => {
  const trimmed = value.trim();
  if (!/^\d+(?:\.\d+)?$/u.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
};

export function validateLabelTemplate(
  values: LabelTemplateFormValues,
  messages: LabelTemplateFormMessages,
): FieldErrors {
  const errors: Record<string, string | undefined> = {};
  if (values.name.trim().length === 0) errors.name = messages.nameRequired;
  const width = sizeOf(values.width);
  const height = sizeOf(values.height);
  if (
    width === undefined ||
    height === undefined ||
    width < LABEL_SIZE_MIN ||
    width > LABEL_SIZE_MAX ||
    height < LABEL_SIZE_MIN ||
    height > LABEL_SIZE_MAX
  ) {
    errors.width = messages.sizeInvalid;
    errors.height = messages.sizeInvalid;
  }
  if (values.fields.length === 0) errors.fields = messages.fieldsInvalid;
  return errors;
}

export function labelTemplateInput(values: LabelTemplateFormValues): LabelTemplateInput {
  return {
    name: values.name.trim(),
    widthMm: sizeOf(values.width) ?? LABEL_SIZE_MIN,
    heightMm: sizeOf(values.height) ?? LABEL_SIZE_MIN,
    fields: [...values.fields],
    fontSize: values.fontSize,
    isDefault: values.isDefault,
  };
}

export function labelTemplateFormOf(template: LabelTemplate): LabelTemplateFormValues {
  return {
    name: template.name,
    width: String(template.widthMm),
    height: String(template.heightMm),
    fields: [...template.fields],
    fontSize: template.fontSize,
    isDefault: template.isDefault,
  };
}

/** 勾选一个字段：新选的排到最后；取消就删掉。 */
export function toggleField(
  fields: readonly LabelFieldKey[],
  field: LabelFieldKey,
  checked: boolean,
): readonly LabelFieldKey[] {
  if (!checked) return fields.filter((entry) => entry !== field);
  return fields.includes(field) ? fields : [...fields, field];
}

/** 选中字段上移 / 下移；边界上原样返回。 */
export function moveField(
  fields: readonly LabelFieldKey[],
  field: LabelFieldKey,
  direction: -1 | 1,
): readonly LabelFieldKey[] {
  const index = fields.indexOf(field);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= fields.length) return fields;
  const next = [...fields];
  next[index] = next[target]!;
  next[target] = field;
  return next;
}

export const ALL_LABEL_FIELDS = LABEL_FIELD_KEYS;
export const ALL_LABEL_FONTS = LABEL_FONT_SIZES;
