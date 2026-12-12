import type { FieldErrors } from '#components/erp/form-dialog';

import type { CreateSalesTargetInput, SalesTarget, TargetMetric } from './client.js';

/**
 * RS-SAL-038 的纯计算：年度目标摊到 12 个月、季度自动求和、表单校验。
 * 页面与组件测试都只依赖这里，不把分配规则写进 JSX。
 */

export const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;
const MONTH_COUNT = MONTHS.length;

/** 金额列 decimal(18,2)，数量列 decimal(18,4)：分配与求和都按列精度取整。 */
export function metricPrecision(metric: TargetMetric): 2 | 4 {
  return metric === 'qty' ? 4 : 2;
}

function minorOf(value: string, precision: number): number | undefined {
  const raw = value.replaceAll(',', '').trim();
  if (raw === '') return 0;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return Math.round(parsed * 10 ** precision);
}

function textOfMinor(minor: number, precision: number): string {
  const sign = minor < 0 ? '-' : '';
  const absolute = Math.abs(minor);
  const whole = Math.floor(absolute / 10 ** precision);
  const fraction = String(absolute % 10 ** precision).padStart(precision, '0');
  return `${sign}${whole}.${fraction}`;
}

/**
 * 「平均分配」：每月 = 年度 / 12，余数全部落在 12 月。
 *
 * 先把年度目标换成最小单位（金额为分、数量为万分之一），按整数分配，避免浮点误差：
 * base = floor(年度 / 12)，余数 = 年度 - base × 12，1–11 月取 base，12 月取 base + 余数。
 * 例如年度 1000.00：100000 分 ÷ 12 = 8333 分余 4 分，1–11 月 83.33，12 月 83.37，合计正好 1000.00。
 * 年度为空或不是正数时返回 12 个 0，由表单校验给出提示。
 */
export function allocateEvenly(annual: string, precision: 2 | 4): readonly string[] {
  const totalMinor = minorOf(annual, precision);
  if (totalMinor === undefined || totalMinor <= 0) {
    return Array.from({ length: MONTH_COUNT }, () => textOfMinor(0, precision));
  }
  const base = Math.floor(totalMinor / MONTH_COUNT);
  const remainder = totalMinor - base * MONTH_COUNT;
  return Array.from({ length: MONTH_COUNT }, (_, index) =>
    textOfMinor(index === MONTH_COUNT - 1 ? base + remainder : base, precision),
  );
}

export function sumMonths(
  months: readonly string[],
  precision: 2 | 4,
): string {
  const total = months.reduce((sum, value) => sum + (minorOf(value, precision) ?? 0), 0);
  return textOfMinor(total, precision);
}

/** 第 quarter 个季度（1–4）的三个月之和；分配后季度不另填，只显示。 */
export function quarterSum(
  months: readonly string[],
  quarter: number,
  precision: 2 | 4,
): string {
  const start = (quarter - 1) * 3;
  return sumMonths(months.slice(start, start + 3), precision);
}

export function monthKey(year: string, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

export function yearOf(periodKey: string): string {
  return periodKey.slice(0, 4);
}

const DASH = '—';

export interface EmployeeGoalRow {
  readonly userId: string;
  readonly name: string;
  readonly department: string;
  readonly annual: number | null;
  readonly quarters: readonly (number | null)[];
  readonly months: readonly (number | null)[];
}

const valueOf = (row: SalesTarget, metric: TargetMetric): number | null =>
  metric === 'qty' ? row.targetQty : (row.targetAmount ?? null);

const sumOf = (values: readonly (number | null)[]): number | null => {
  const present = values.filter((value): value is number => value !== null);
  return present.length === 0 ? null : present.reduce((sum, value) => sum + value, 0);
};

/**
 * 一页目标折成员工行：12 个月各取一条月度目标；季度由所属三个月求和，
 * 只有在完全没有月度行时才回落到季度目标行；全年同理先月度、再季度，
 * 两者都不重复相加（同时存在时以月度为准，避免同一笔目标被算两次）。
 */
export function employeeRows(
  rows: readonly SalesTarget[],
  year: string,
  metric: TargetMetric,
  people: ReadonlyMap<string, { readonly departmentName: string | null }>,
): readonly EmployeeGoalRow[] {
  const byUser = new Map<
    string,
    { name: string; months: Map<number, number | null>; quarters: Map<number, number | null> }
  >();
  for (const row of rows) {
    if (yearOf(row.periodKey) !== year) continue;
    const current = byUser.get(row.userId) ?? {
      name: row.user?.name ?? row.userId,
      months: new Map<number, number | null>(),
      quarters: new Map<number, number | null>(),
    };
    if (row.period === 'month') {
      const month = Number(row.periodKey.slice(5));
      if (Number.isInteger(month) && month >= 1 && month <= 12) {
        current.months.set(month, valueOf(row, metric));
      }
    } else {
      const quarter = Number(row.periodKey.slice(5));
      if (Number.isInteger(quarter) && quarter >= 1 && quarter <= 4) {
        current.quarters.set(quarter, valueOf(row, metric));
      }
    }
    byUser.set(row.userId, current);
  }
  return [...byUser.entries()]
    .map(([userId, current]) => {
      const months = MONTHS.map((month) => current.months.get(month) ?? null);
      const quarters = [1, 2, 3, 4].map((quarter) => {
        const fromMonths = sumOf(months.slice((quarter - 1) * 3, quarter * 3));
        // 季度表头按旧系统口径由所属三个月求和；只有在完全没有月度行时才回落到季度目标行。
        return fromMonths ?? current.quarters.get(quarter) ?? null;
      });
      const annual = sumOf(months) ?? sumOf(quarters);
      return {
        userId,
        name: current.name,
        department: people.get(userId)?.departmentName ?? DASH,
        annual,
        quarters,
        months,
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

export interface TargetFormValues {
  readonly userIds: readonly string[];
  readonly metric: TargetMetric;
  readonly year: string;
  readonly annual: string;
  readonly months: readonly string[];
}

export function emptyTargetForm(year: number): TargetFormValues {
  const precision = 2;
  return {
    userIds: [],
    metric: 'amount',
    year: String(year),
    annual: '',
    months: Array.from({ length: MONTH_COUNT }, () => textOfMinor(0, precision)),
  };
}

export function blankMonths(precision: 2 | 4): readonly string[] {
  return Array.from({ length: MONTH_COUNT }, () => textOfMinor(0, precision));
}

export interface TargetValidationCopy {
  readonly users: string;
  readonly year: string;
  readonly annual: string;
  readonly months: string;
  readonly month: string;
}

export function validateTargetForm(
  values: TargetFormValues,
  copy: TargetValidationCopy,
): FieldErrors {
  const errors: Record<string, string | undefined> = {};
  if (values.userIds.length === 0) errors.users = copy.users;
  const year = values.year.trim();
  const yearNumber = Number(year);
  if (
    !/^\d{4}$/u.test(year) ||
    !Number.isInteger(yearNumber) ||
    yearNumber < 2000 ||
    yearNumber > 2100
  ) {
    errors.year = copy.year;
  }
  const precision = metricPrecision(values.metric);
  const annual = minorOf(values.annual, precision);
  if (annual === undefined || annual <= 0) errors.annual = copy.annual;
  let positive = false;
  values.months.forEach((value, index) => {
    const minor = minorOf(value, precision);
    if (minor === undefined) {
      errors[`month-${index}`] = copy.month;
      return;
    }
    if (minor > 0) positive = true;
  });
  const total = values.months.reduce(
    (sum, value) => sum + (minorOf(value, precision) ?? 0),
    0,
  );
  if (!positive || total <= 0) errors.months = copy.months;
  return errors;
}

/**
 * 保存：每个选中的员工每月一条 POST，期间为 month。考核指标决定数值落在
 * targetAmount 还是 targetQty，另一列按服务端默认 0 发送。
 */
export function targetCreateInputs(
  values: TargetFormValues,
): readonly CreateSalesTargetInput[] {
  const year = values.year.trim();
  return values.userIds.flatMap((userId) =>
    MONTHS.map((month, index) => {
      const value = Number(values.months[index] ?? '0');
      return {
        userId,
        period: 'month' as const,
        periodKey: monthKey(year, month),
        targetAmount: values.metric === 'amount' ? value : 0,
        targetQty: values.metric === 'qty' ? value : 0,
      };
    }),
  );
}
