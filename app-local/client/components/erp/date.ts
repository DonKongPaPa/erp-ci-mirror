import { format, isValid, parseISO } from 'date-fns';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;
// 手打日期：年份四位，月日 1–2 位，分隔符三种各一种但必须前后一致（`\2` 回引）。
const LOOSE_DATE = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/u;

/** 严格按 YYYY-MM-DD 解析：既拒绝别的写法，也拒绝 2 月 30 日这种会被 Date 自动进位的日子。 */
export function parseFieldDate(text: string): Date | undefined {
  if (!ISO_DATE.test(text)) return undefined;
  const date = parseISO(text);
  if (!isValid(date) || format(date, 'yyyy-MM-dd') !== text) return undefined;
  return date;
}

/**
 * 归一化手打的日期（D-101）：`2026-1-5`、`2026/1/5`、`2026.1.5` 这类不补零的写法
 * 解析并补零成 `YYYY-MM-DD`；写法对不上或日子不存在（2 月 30 日、13 月）返回 `undefined`。
 */
export function normalizeDateInput(text: string): string | undefined {
  const match = LOOSE_DATE.exec(text.trim());
  if (!match) return undefined;
  const normalized = `${match[1]}-${match[3].padStart(2, '0')}-${match[4].padStart(2, '0')}`;
  return parseFieldDate(normalized) === undefined ? undefined : normalized;
}
