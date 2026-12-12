import type { EmployeeChange, EmployeeRow } from './client.js';

/**
 * 数据单元格不靠 truncate 挤窄：宽表在自己的容器里横向滚动，列值完整可读。
 * 完整值仍挂 title，窄屏的卡片视图里也能悬停看全文。
 */
export const EMPLOYEE_CELL_CLASS = 'min-w-0';

/** 显示用：姓名，其次用户名，最后工号；不是个人联系信息。 */
export function employeeLabel(row: EmployeeRow): string {
  return row.name ?? row.username ?? row.employeeNo;
}

/**
 * 变动记录里的岗位值是岗位 id；查得到标题就显示标题，查不到退回原值（代码）。
 * 只映射岗位一类变更，其余变更照原样显示。
 */
export function changeDisplayValue(
  change: EmployeeChange,
  titles: ReadonlyMap<string, string>,
): { readonly from: string | null; readonly to: string | null } {
  const resolve = (value: string | null): string | null =>
    value === null ? null : (titles.get(value) ?? value);
  if (change.kind !== 'position') return { from: change.fromValue, to: change.toValue };
  return { from: resolve(change.fromValue), to: resolve(change.toValue) };
}

/** 服务端把多条离职前检查理由用分号拼成一个字符串；页面分行显示。 */
export function splitReasons(value: string | undefined): readonly string[] {
  if (!value) return [];
  return value
    .split(/[;；]/u)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}
