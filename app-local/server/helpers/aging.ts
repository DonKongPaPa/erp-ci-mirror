/**
 * RS-INV-030 呆滞天数：`stock_transactions` 里 `qtyDelta < 0` 的最大 `at` 是最近出库日期；
 * 天数按「今天 UTC 日历日 − 最近出库 UTC 日历日」算，不读时钟、不读库，便于独立单测。
 * 用日历日而不是 24 小时整除：跨时区与夏令时只改变时刻，不改变「哪一天出的库」。
 */
export type AgingTier = '30' | '60' | '90' | '180';

export const AGING_TIERS: readonly AgingTier[] = ['30', '60', '90', '180'];

export function idleDays(lastOutboundAt: string | Date, today: string | Date): number {
  const last = new Date(lastOutboundAt);
  const now = new Date(today);
  const lastDay = Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), last.getUTCDate());
  const todayDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.max(0, Math.round((todayDay - lastDay) / 86_400_000));
}

/**
 * 档位是互斥区间，不是「≥N 天」的叠加：30 = 30–59，60 = 60–89，90 = 90–179，180 = ≥180。
 * 从未出库没有基准日，按无限久归入 180 档（界面显示「从未出库」，不编造天数）。
 */
export function agingTierOf(days: number | null): AgingTier | null {
  if (days === null || days >= 180) return '180';
  if (days >= 90) return '90';
  if (days >= 60) return '60';
  if (days >= 30) return '30';
  return null;
}
