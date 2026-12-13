/**
 * R019-07：物品标签模板的前端共享形状与字段键。模板在库里只存稳定的字段键，
 * 显示名由各页面按当前语言翻译；字段数组的顺序就是打印顺序。
 */
export const LABEL_FIELD_KEYS = [
  'itemCode', 'itemName', 'spec', 'unit', 'category', 'quantity',
] as const;
export type LabelFieldKey = (typeof LABEL_FIELD_KEYS)[number];

export const LABEL_FONT_SIZES = ['small', 'medium', 'large'] as const;
export type LabelFontSize = (typeof LABEL_FONT_SIZES)[number];

export interface LabelTemplate {
  readonly id: string;
  readonly name: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly fields: readonly LabelFieldKey[];
  readonly fontSize: LabelFontSize;
  readonly isDefault: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const LABEL_FIELD_TITLE_KEYS: Readonly<Record<LabelFieldKey, string>> = {
  itemCode: 'labelTemplates.field.itemCode',
  itemName: 'labelTemplates.field.itemName',
  spec: 'labelTemplates.field.spec',
  unit: 'labelTemplates.field.unit',
  category: 'labelTemplates.field.category',
  quantity: 'labelTemplates.field.quantity',
};

export const labelFieldTitle = (
  field: LabelFieldKey,
  t: (key: string) => string,
): string => t(LABEL_FIELD_TITLE_KEYS[field]);

/** 打印视图与弹窗预览共用：一条标签上的一行。 */
export interface LabelLine {
  readonly field: LabelFieldKey;
  readonly label: string;
  readonly value: string;
}

export interface LabelItem {
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unitCode: string;
  readonly categoryCode: string | null;
}

export interface LabelNames {
  readonly unit?: string;
  readonly category?: string;
}

const DASH = '—';

export function labelLines(
  template: Pick<LabelTemplate, 'fields'>,
  item: LabelItem,
  quantity: string,
  names: LabelNames,
  t: (key: string) => string,
): readonly LabelLine[] {
  const valueOf = (field: LabelFieldKey): string => {
    switch (field) {
      case 'itemCode':
        return item.code;
      case 'itemName':
        return item.name;
      case 'spec':
        return item.spec ?? DASH;
      case 'unit':
        return names.unit ?? item.unitCode;
      case 'category':
        return names.category ?? item.categoryCode ?? DASH;
      case 'quantity':
        return quantity.trim() || DASH;
    }
  };
  return template.fields.map((field) => ({
    field,
    label: labelFieldTitle(field, t),
    value: valueOf(field),
  }));
}
