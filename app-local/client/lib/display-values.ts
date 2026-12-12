/**
 * 明细里标识字段的显示口径。服务端回的是 id，界面只能画名称 / 单号 / 编码；
 * 查不到可读值时画破折号，绝不把裸 UUID 暴露给用户。
 *
 * 与 `product-units/index.tsx` 的 `UUID_LIKE` 守卫同一条规矩，这里抽成全站共用，
 * 免得每个明细表各写一遍正则。
 */

const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * 可读值原样显示；`null`/空串/裸 UUID 换成 `empty`（默认破折号）。
 * 夹具与老数据里常见的短 id（如 `w1`）不是 UUID，保持原样，不改变既有页面。
 */
export function labelOrDash(
  value: string | null | undefined,
  empty = '—',
): string {
  if (value === null || value === undefined || value === '') return empty;
  return UUID_LIKE.test(value) ? empty : value;
}

/** 从多个候选取第一个可读值（上游单号可以是销售订单号或对账单号），全不可读时画破折号。 */
export function firstLabel(
  ...values: readonly (string | null | undefined)[]
): string {
  for (const value of values) {
    const label = labelOrDash(value, '');
    if (label) return label;
  }
  return '—';
}
