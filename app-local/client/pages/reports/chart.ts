/**
 * RS-RPT-006 图表类报表：把 run 回来的列与行折成 echarts 的 option。
 * 这里是纯函数，不 import echarts —— 组件测试只验聚合与日/月/年分桶，不需要画布。
 */

import type { ReportResult } from './model.js';

export type ChartGranularity = 'day' | 'month' | 'year';
export type ChartSeries = { name: string; type: 'bar' | 'line'; data: number[] };
export interface ChartOption {
  readonly xAxis: { type: 'category'; data: string[] };
  readonly yAxis: { type: 'value' };
  readonly legend: { data: string[] };
  readonly series: readonly ChartSeries[];
}

/** 只有 YYYY-MM-DD 前缀的字符串能分桶；没有日期维度时按行号出类别。 */
export function bucketOf(value: unknown, granularity: ChartGranularity): string | null {
  if (typeof value !== 'string') return null;
  if (!/^\d{4}-\d{2}-\d{2}/u.test(value)) return null;
  if (granularity === 'year') return value.slice(0, 4);
  if (granularity === 'month') return value.slice(0, 7);
  return value.slice(0, 10);
}

/**
 * 以第一列做 X 轴，数值列按 X 桶求和；桶按出现顺序稳定排列。
 * 没有数值列时给空 series —— 图表区显示空态，不画一条 0 线。
 */
export function chartOptionOf(
  result: ReportResult,
  granularity: ChartGranularity,
  labelOf: (key: string) => string,
): ChartOption {
  const columns = result.columns;
  if (columns.length === 0 || result.items.length === 0) {
    return { xAxis: { type: 'category', data: [] }, yAxis: { type: 'value' }, legend: { data: [] }, series: [] };
  }
  const xKey = columns[0].key;
  const numeric = columns.filter((column) => column.type === 'number');
  const buckets: string[] = [];
  const byBucket = new Map<string, Map<string, number>>();
  result.items.forEach((item, index) => {
    const raw = item[xKey];
    const bucket = bucketOf(raw, granularity) ?? `${index + 1}`;
    let sums = byBucket.get(bucket);
    if (sums === undefined) {
      sums = new Map<string, number>();
      buckets.push(bucket);
      byBucket.set(bucket, sums);
    }
    for (const column of numeric) {
      const value = item[column.key];
      sums.set(column.key, (sums.get(column.key) ?? 0) + (typeof value === 'number' ? value : 0));
    }
  });
  // 标注回调返回类型：否则三元表达式被推断成 string，赋给 ChartSeries[] 时 TS2322。
  const series = numeric.map((column, index): ChartSeries => ({
    name: labelOf(column.labelKey),
    type: index === 0 ? 'bar' : 'line',
    data: buckets.map((bucket) => byBucket.get(bucket)?.get(column.key) ?? 0),
  }));
  return {
    xAxis: { type: 'category', data: buckets },
    yAxis: { type: 'value' },
    legend: { data: series.map((one) => one.name) },
    series,
  };
}
