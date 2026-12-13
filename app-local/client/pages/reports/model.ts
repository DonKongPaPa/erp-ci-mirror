/** R-078 通用报表页的形状与格式：键白名单由 schema 端点给，页面不自己造键。 */

export const REPORT_CATEGORIES = ['purchase', 'sales', 'stock', 'finance', 'production'] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

export interface ReportBrief {
  readonly key: string;
  readonly titleKey: string;
  readonly category: ReportCategory;
}

/**
 * 报表名称的模糊搜索：按空白切词，每个词都要包含在名称里（不区分大小写）。
 * 与列表搜索口径一致；空查询不过滤。
 */
export function matchesReportName(query: string, name: string): boolean {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  if (terms.length === 0) return true;
  const text = name.toLocaleLowerCase();
  return terms.every((term) => text.includes(term));
}

export type ReportFilterType =
  | 'text' | 'date' | 'enum' | 'dict' | 'minimum'
  | 'partner' | 'item' | 'itemCategory' | 'warehouse' | 'user' | 'project';

export interface ReportFilterOption {
  readonly value: string;
  /** 语言包 key，页面 t() 取词。 */
  readonly label: string;
}

export interface ReportFilterSpec {
  readonly type: ReportFilterType;
  readonly options?: readonly ReportFilterOption[];
  readonly dictType?: string;
  readonly dateMode?: 'day' | 'range';
  readonly kind?: 'customer' | 'supplier';
}

export interface ReportColumnRef {
  readonly type: 'item' | 'itemCategory' | 'partner' | 'warehouse' | 'user' | 'project' | 'dict';
  readonly dictType?: string;
}

export interface ReportColumn {
  readonly key: string;
  readonly labelKey: string;
  readonly type: 'text' | 'number' | 'date';
  readonly filter?: ReportFilterSpec;
  readonly ref?: ReportColumnRef;
  /** 金额列：数字前加货币符号；数量、百分比、天数、次数不带。 */
  readonly money?: boolean;
}

export interface ReportSchema {
  readonly dimensions: readonly string[];
  readonly measures: readonly string[];
  readonly columns: readonly ReportColumn[];
}

/** 单日、区间、枚举/字典/档案的单值或数组；空串与空数组是「全部」。 */
export type ReportFilterValue =
  | string | string[] | { from: string; to: string };

/** 空串 / 空数组 / 空区间都是「全部」，不提交给服务端。 */
export function isAllFilter(value: ReportFilterValue | undefined): boolean {
  if (value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return value.from === '' && value.to === '';
}

/**
 * RS-RPT-002「先选对象才出列」：设计 R-078.md:262 只写「由定义维度与页面控制」，
 * 没写逐张的必填维度。任务书的保守口径是「维度含物品或仓库的，至少选一个」；
 * 这里按定义里维度的 `filter` 类型判定，不按键名猜（生15 的缺陷物品也是物品选择器）。
 */
export function requiredObjectDimensions(schema: ReportSchema): readonly string[] {
  const filterTypeByDimension = new Map(
    schema.columns.map((column) => [column.key, column.filter?.type]),
  );
  return schema.dimensions.filter((dimension) => {
    const type = filterTypeByDimension.get(dimension);
    return type === 'item' || type === 'warehouse';
  });
}

/** 返回还差哪些对象维度；空数组表示可以出数。必填维度里任选一个即可。 */
export function missingObjectDimensions(
  schema: ReportSchema,
  filters: Readonly<Record<string, ReportFilterValue | undefined>>,
): readonly string[] {
  const required = requiredObjectDimensions(schema);
  return required.some((dimension) => !isAllFilter(filters[dimension]))
    ? []
    : required;
}

export interface RunReportInput {
  readonly filters: Readonly<Record<string, ReportFilterValue>>;
  readonly dimensions: readonly string[];
  readonly measures: readonly string[];
  readonly page: number;
  readonly pageSize: number;
}

export interface ReportResult {
  readonly columns: readonly ReportColumn[];
  readonly items: readonly Record<string, string | number | null>[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

/** 空值画破折号；数字两位小数带千分位，金额再带货币符号，别把缺数画成 0。 */
export function formatCell(
  value: string | number | null | undefined,
  type: ReportColumn['type'],
  locale: string,
  money = false,
): string {
  if (value === null || value === undefined || value === '') return '—';
  if (type === 'number' && typeof value === 'number')
    return `${money ? '¥' : ''}${new Intl.NumberFormat(locale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value)}`;
  return String(value);
}
