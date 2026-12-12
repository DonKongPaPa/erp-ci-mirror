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
