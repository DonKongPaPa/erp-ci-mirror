/**
 * 手填数值的共用校验原语：解析文字，按服务端的口径限制下限、上限与小数位。
 *
 * 存在理由：订单、报价、请购、财务、对账五个表单原先各写一份正则，规则写歪一处
 * 就会把服务端拒收的值交上去。服务端对多出的小数位是「拒绝」而不是「取整」
 * （`finance.ts` / `reconciliation.ts` 的 `roundAmount(x, 2) !== x`），所以这里
 * 返回 `undefined` 让调用方给出字段级红字，绝不悄悄四舍五入用户填的数。
 */

export interface NumberLimits {
  /** 下限（含），与服务端 `nonnegative()` 同义；不传即不限制。 */
  readonly min?: number;
  /** 上限（含）；不传即不限制。 */
  readonly max?: number;
  /** 最多几位小数；不传即不限制。 */
  readonly decimals?: number;
}

/**
 * 十进制文字 → 数值。空串、非数字、千分位、科学记数、越界或小数位超限都返回
 * `undefined`。小数位按浮点取值判断，与服务端 `roundAmount` 的口径一致。
 */
export function parseNumber(
  text: string,
  limits: NumberLimits = {},
): number | undefined {
  const value = text.trim();
  if (!/^-?\d+(\.\d+)?$/u.test(value)) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number)) return undefined;
  const { min, max, decimals } = limits;
  if (min !== undefined && number < min) return undefined;
  if (max !== undefined && number > max) return undefined;
  if (
    decimals !== undefined &&
    Math.round(number * 10 ** decimals) / 10 ** decimals !== number
  )
    return undefined;
  return number;
}
