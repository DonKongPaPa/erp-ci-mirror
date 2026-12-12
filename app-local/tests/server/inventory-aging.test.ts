import { describe, expect, it } from 'vitest';

import { agingTierOf, idleDays } from '../../server/helpers/aging.js';

/**
 * RS-INV-030：呆滞天数只由「最近出库日期 + 今天」两个入参算出，不读库、不读当前时刻。
 * 日期按 UTC 日历日对齐：跨时区只影响时刻，不影响天数；未来日期按 0 天算。
 */
describe('RS-INV-030 呆滞天数算法', () => {
  it('同一 UTC 日历日算 0 天，跨日按日历日差算', () => {
    expect(idleDays('2026-12-02T20:00:00Z', '2026-12-02T01:00:00Z')).toBe(0);
    expect(idleDays('2026-12-01T23:30:00+08:00', '2026-12-03T00:30:00Z')).toBe(2);
    expect(idleDays('2026-01-31T23:00:00Z', '2026-02-01T00:30:00Z')).toBe(1);
    expect(idleDays('2024-02-28T10:00:00Z', '2024-03-01T10:00:00Z')).toBe(2);
  });

  it('出库日期在今天之后按 0 天，不回负数', () => {
    expect(idleDays('2026-12-05T00:00:00Z', '2026-12-03T00:00:00Z')).toBe(0);
  });

  it('档位是互斥区间：30/60/90/180 的边界各归其位', () => {
    for (const [days, tier] of [
      [0, null], [29, null], [30, '30'], [59, '30'],
      [60, '60'], [89, '60'], [90, '90'], [179, '90'],
      [180, '180'], [400, '180'],
    ] as const) {
      expect(agingTierOf(days), `${days} 天`).toBe(tier);
    }
  });

  it('从未出库没有天数，归入最高档位', () => {
    expect(agingTierOf(null)).toBe('180');
  });
});
