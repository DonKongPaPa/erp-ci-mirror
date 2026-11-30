import { describe, expect, it } from 'vitest';

import {
  BOM_LINES,
  batchMetrics,
  bestOnTime,
  bomSummary,
  cheapestQualified,
  compareSegments,
  filterSuppliers,
  lineCost,
  newSuppliers,
  readCompareQuery,
  switchLine,
  writeCompareQuery,
  type BatchRow,
  type CompareQuery,
} from '../../client/extensions/dev-design-samples/price-compare-model.js';

const DEFAULT_QUERY: CompareQuery = {
  item: 'line-steel',
  sort: 'price',
  supplierIds: [],
  quality100: false,
  minOnTime: null,
  onlyNew: false,
};

function batch(partial: Partial<BatchRow>): BatchRow {
  return {
    id: 'batch-1',
    batchNo: 'PC-2026-0001-01',
    date: '2026-09-01',
    orderNo: 'CG-2026-0001',
    qty: '10.0000',
    unitPrice: '10.0000',
    verdict: 'qualified',
    deviationDays: 0,
    sourceDocNo: 'RK-2026-0001',
    ...partial,
  };
}

describe('R-015 比价打样模型：批次口径', () => {
  it('加权均价按数量、合格率与准时率按批次、最近到货取最大日期', () => {
    const metrics = batchMetrics([
      batch({
        id: 'b1',
        date: '2026-09-01',
        qty: '10.0000',
        unitPrice: '10.0000',
      }),
      batch({
        id: 'b2',
        date: '2026-09-11',
        qty: '30.0000',
        unitPrice: '12.0000',
        deviationDays: -2,
      }),
      batch({
        id: 'b3',
        date: '2026-09-21',
        qty: '20.0000',
        unitPrice: '14.0000',
        verdict: 'rejected',
        deviationDays: 3,
      }),
    ]);
    expect(metrics.weightedAvgPrice).toBe('12.3333');
    expect(metrics.passRate).toBe(66.7);
    expect(metrics.onTimeRate).toBe(66.7);
    expect(metrics.batchCount).toBe(3);
    expect(metrics.latestArrivalDate).toBe('2026-09-21');
  });

  it('没有批次时三个比率回 null，不造 0', () => {
    expect(batchMetrics([])).toEqual({
      weightedAvgPrice: '0.0000',
      passRate: null,
      onTimeRate: null,
      batchCount: 0,
      latestArrivalDate: '',
    });
  });

  it('样例 BOM：4 行、其中 1 行没有报价；第 1 行 5 家里 2 家是新供应商', () => {
    expect(BOM_LINES).toHaveLength(4);
    const steel = BOM_LINES[0]!;
    expect(steel.suppliers).toHaveLength(5);
    expect(steel.suppliers.filter((supplier) => supplier.isNew)).toHaveLength(
      2,
    );
    expect(BOM_LINES[3]!.suppliers).toHaveLength(0);
    expect(
      steel.suppliers.find((supplier) => supplier.id === 'sup-pc-a'),
    ).toMatchObject({
      isNew: false,
      batchCount: 10,
      passRate: 100,
      onTimeRate: 90,
    });
    expect(
      steel.suppliers.find((supplier) => supplier.id === 'sup-pc-c'),
    ).toMatchObject({ passRate: 83.3, onTimeRate: 83.3 });
    expect(
      steel.suppliers.find((supplier) => supplier.id === 'sup-pc-e'),
    ).toMatchObject({ isNew: true, batchCount: 1, onTimeRate: 0 });
  });
});

describe('R-015 比价打样模型：分段、排序与筛选', () => {
  const steel = BOM_LINES[0]!;

  it('老供应商按价格升序，新供应商单独一段且不混排', () => {
    const segments = compareSegments(steel, DEFAULT_QUERY);
    expect(segments.established.map((row) => row.name)).toEqual([
      '样例丙',
      '样例乙',
      '样例甲',
    ]);
    expect(segments.fresh.map((row) => row.name)).toEqual(['样例丁', '样例戊']);
  });

  it('综合表现按合格率 → 准时率 → 批次数依次比较，不合成一个分数', () => {
    const segments = compareSegments(steel, {
      ...DEFAULT_QUERY,
      sort: 'performance',
    });
    expect(segments.established.map((row) => row.name)).toEqual([
      '样例甲',
      '样例乙',
      '样例丙',
    ]);
  });

  it('筛选：只看新供应商时老供应商段为空；合格率与准时率同时生效', () => {
    expect(
      compareSegments(steel, { ...DEFAULT_QUERY, onlyNew: true }).established,
    ).toEqual([]);
    const quality = filterSuppliers(steel.suppliers, {
      ...DEFAULT_QUERY,
      quality100: true,
    });
    expect(quality.map((row) => row.name)).toEqual([
      '样例甲',
      '样例乙',
      '样例丁',
      '样例戊',
    ]);
    const both = filterSuppliers(steel.suppliers, {
      ...DEFAULT_QUERY,
      quality100: true,
      minOnTime: 90,
    });
    expect(both.map((row) => row.name)).toEqual(['样例甲', '样例丁']);
  });
});

describe('R-015 比价打样模型：应用成本与 BOM 汇总', () => {
  const steel = BOM_LINES[0]!;

  it('应用到 BOM 行的成本变化与节省', () => {
    expect(lineCost(steel, 'sup-pc-a')).toEqual({
      before: '1500.00',
      after: '1476.00',
      savings: '24.00',
    });
    expect(lineCost(steel, 'missing')).toBeNull();
  });

  it('BOM 汇总：4 行、1 行未比价；应用后预计节省累计', () => {
    expect(bomSummary({})).toEqual({
      totalLines: 4,
      unquotedLines: 1,
      estimatedSavings: '0.00',
    });
    expect(bomSummary({ 'line-steel': 'sup-pc-a' })).toEqual({
      totalLines: 4,
      unquotedLines: 1,
      estimatedSavings: '24.00',
    });
    expect(
      bomSummary({ 'line-steel': 'sup-pc-a', 'line-sensor': 'sup-pc-b' }),
    ).toEqual({
      totalLines: 4,
      unquotedLines: 1,
      estimatedSavings: '36.00',
    });
  });
});

describe('R-015 比价打样模型：URL 与 AI 样例', () => {
  it('URL 读写：默认值不写，筛选与排序能往返', () => {
    expect(writeCompareQuery(DEFAULT_QUERY).toString()).toBe('');
    const query = readCompareQuery(
      new URLSearchParams(
        'item=line-sensor&sort=performance&suppliers=sup-pc-a%2Csup-pc-b&quality=100&ontime=90&new=1',
      ),
    );
    expect(query).toEqual({
      item: 'line-sensor',
      sort: 'performance',
      supplierIds: ['sup-pc-a', 'sup-pc-b'],
      quality100: true,
      minOnTime: 90,
      onlyNew: true,
    });
    expect(writeCompareQuery(query).get('item')).toBe('line-sensor');
    expect(writeCompareQuery(query).get('suppliers')).toBe('sup-pc-a,sup-pc-b');
    expect(writeCompareQuery(query).get('new')).toBe('1');
  });

  it('非法物料与排序回落到默认；换行清掉筛选、保留排序', () => {
    const fallback = readCompareQuery(
      new URLSearchParams('item=missing&sort=bogus'),
    );
    expect(fallback.item).toBe('line-steel');
    expect(fallback.sort).toBe('price');
    const switched = switchLine(
      { ...DEFAULT_QUERY, sort: 'performance', quality100: true },
      'line-bolt',
    );
    expect(switched).toEqual({
      item: 'line-bolt',
      sort: 'performance',
      supplierIds: [],
      quality100: false,
      minOnTime: null,
      onlyNew: false,
    });
  });

  it('AI 样例的答案与草案条件来自同一份数据', () => {
    const steel = BOM_LINES[0]!;
    const cheapest = cheapestQualified(steel);
    expect(cheapest.bestEstablished?.name).toBe('样例乙');
    expect(cheapest.newCount).toBe(2);
    expect(newSuppliers(steel).map((row) => row.name)).toEqual([
      '样例丁',
      '样例戊',
    ]);
    const onTime = bestOnTime(steel);
    expect(onTime.best?.name).toBe('样例丁');
    expect(onTime.bestEstablished?.name).toBe('样例甲');
  });
});
