import { describe, expect, it } from 'vitest';

import { bucketOf, chartOptionOf } from '../../client/pages/reports/chart.js';
import type { ReportResult } from '../../client/pages/reports/model.js';

const result: ReportResult = {
  columns: [
    { key: 'date', labelKey: 'reporting.columns.date', type: 'text' },
    { key: 'item', labelKey: 'reporting.columns.item', type: 'text' },
    { key: 'qty', labelKey: 'reporting.columns.qty', type: 'number' },
    { key: 'amount', labelKey: 'reporting.columns.amount', type: 'number' },
  ],
  items: [
    { date: '2026-11-01', item: '甲', qty: 2, amount: 20 },
    { date: '2026-11-15', item: '乙', qty: 3, amount: 30 },
    { date: '2026-12-02', item: '丙', qty: 4, amount: 40 },
  ],
  total: 3, page: 1, pageSize: 20,
};
const labelOf = (key: string) => (key === 'reporting.columns.qty' ? '数量' : '金额');

describe('RS-RPT-006 图表聚合口径', () => {
  it('日/月/年按日期前缀分桶，非日期值不分桶', () => {
    expect(bucketOf('2026-11-01', 'day')).toBe('2026-11-01');
    expect(bucketOf('2026-11-01', 'month')).toBe('2026-11');
    expect(bucketOf('2026-11-01', 'year')).toBe('2026');
    expect(bucketOf('UUID-1234', 'month')).toBeNull();
  });

  it('按第一列分桶，数值列求和；按月时同月合并成一根柱', () => {
    const day = chartOptionOf(result, 'day', labelOf);
    expect(day.xAxis.data).toEqual(['2026-11-01', '2026-11-15', '2026-12-02']);
    expect(day.series[0]?.data).toEqual([2, 3, 4]);

    const month = chartOptionOf(result, 'month', labelOf);
    expect(month.xAxis.data).toEqual(['2026-11', '2026-12']);
    expect(month.series[0]?.data).toEqual([5, 4]);
    expect(month.series[1]?.data).toEqual([50, 40]);
    expect(month.legend.data).toEqual(['数量', '金额']);
  });

  it('没有数值列或没有行时给空 series，图表区走空态', () => {
    expect(chartOptionOf({ ...result, columns: result.columns.slice(0, 2) }, 'day', labelOf).series)
      .toEqual([]);
    expect(chartOptionOf({ ...result, items: [] }, 'day', labelOf).series).toEqual([]);
  });
});
