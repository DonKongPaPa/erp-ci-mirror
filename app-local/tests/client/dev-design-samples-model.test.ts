import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PAGE_SIZE,
  ORDER_PRESETS,
  applyPreset,
  readIdList,
  writeIdList,
  SAMPLE_ORDERS,
  SAMPLE_STOCK,
  filterOrders,
  filterStock,
  highlightSegments,
  highlightTerms,
  inDayRange,
  inRange,
  matchCurrentQuery,
  matchQuery,
  pageSlice,
  readSampleQuery,
  sortRows,
  switchView,
  writeSampleQuery,
  type SampleQuery,
} from '../../client/extensions/dev-design-samples/model.js';

/** 默认查询（无搜索、无条件）：每条用例只覆盖自己那几项。 */
function query(overrides: Partial<SampleQuery> = {}): SampleQuery {
  return { ...readSampleQuery(new URLSearchParams()), ...overrides };
}

describe('R-101 搜索语义', () => {
  const columns = ['orderNo', 'supplierName', 'remark', 'itemNames'];
  const row = {
    orderNo: 'CG-20261101-0001',
    supplierName: '华东精工材料（样例）',
    remark: '需分批发货',
    itemNames: '冷轧钢板',
  };

  it('命中列中段的字，不分大小写', () => {
    expect(matchQuery(columns, row, '20261101')).toBe(true);
    expect(matchQuery(columns, row, 'cg-2026')).toBe(true);
    expect(matchQuery(columns, row, '精工')).toBe(true);
    expect(matchQuery(columns, row, '不存在')).toBe(false);
  });

  it('首尾空格忽略，多个词同时满足（可以命中不同列）', () => {
    expect(matchQuery(columns, row, '  华东  ')).toBe(true);
    expect(matchQuery(columns, row, '华东 钢板')).toBe(true);
    expect(matchQuery(columns, row, '华东 不存在')).toBe(false);
    // 全角空格也算分隔。
    expect(matchQuery(columns, row, '华东　钢板')).toBe(true);
  });

  it('「现状」整串匹配：带空格的多个词不切分', () => {
    expect(matchCurrentQuery(columns, row, '华东')).toBe(true);
    expect(matchCurrentQuery(columns, row, '华东 钢板')).toBe(false);
  });

  it('高亮按命中词切片，大小写不敏感，原文一个字节不改', () => {
    const segments = highlightSegments('CG-20261101-0001', ['0001', '2026']);
    expect(segments.map((segment) => segment.text).join('')).toBe(
      'CG-20261101-0001',
    );
    expect(
      segments
        .filter((segment) => segment.match)
        .map((segment) => segment.text),
    ).toEqual(['2026', '0001']);
    expect(highlightSegments('无命中', ['zzz'])).toEqual([
      { text: '无命中', match: false, start: 0 },
    ]);
    expect(highlightTerms('  华东  钢板 ')).toEqual(['华东', '钢板']);
    // 较长的词优先：命中同一位置时不会先切成短词。
    expect(highlightTerms('华东精工 钢板')).toEqual(['华东精工', '钢板']);
  });
});

describe('R-101 区间与日期语义', () => {
  it('数值区间含端点，填一端就是单边，两端都空是全部', () => {
    expect(inRange('2000', '2000', '2500')).toBe(true);
    expect(inRange('2500', '2000', '2500')).toBe(true);
    expect(inRange('1999.99', '2000', '2500')).toBe(false);
    expect(inRange('2500.01', '2000', '2500')).toBe(false);
    expect(inRange('10', '10', '')).toBe(true);
    expect(inRange('10', '', '10')).toBe(true);
    expect(inRange('11', '', '10')).toBe(false);
    expect(inRange('999', '', '')).toBe(true);
  });

  it('本地日历日区间含端点，只填一端是单边', () => {
    expect(inDayRange('2026-11-01', '2026-11-01', '2026-11-02')).toBe(true);
    expect(inDayRange('2026-11-02', '2026-11-01', '2026-11-02')).toBe(true);
    expect(inDayRange('2026-11-03', '2026-11-01', '2026-11-02')).toBe(false);
    expect(inDayRange('2026-11-01', '2026-11-01', '')).toBe(true);
    expect(inDayRange('2026-10-31', '2026-11-01', '')).toBe(false);
    expect(inDayRange('', '2026-11-01', '')).toBe(false);
    expect(inDayRange('', '', '')).toBe(true);
  });
});

describe('R-101 筛选组合', () => {
  it('状态多选取任一：草稿与已下单都在，已到货不在', () => {
    const rows = filterOrders(
      SAMPLE_ORDERS,
      query({ status: ['draft', 'ordered'] }),
    );
    expect(rows).toHaveLength(18);
    expect(new Set(rows.map((row) => row.status))).toEqual(
      new Set(['draft', 'ordered']),
    );
  });

  it('金额区间含端点：2000–2500 命中三张', () => {
    const rows = filterOrders(
      SAMPLE_ORDERS,
      query({ amountMin: '2000', amountMax: '2500' }),
    );
    expect(rows.map((row) => row.amount)).toEqual([
      '2103.50',
      '2240.75',
      '2378.00',
    ]);
  });

  it('日期区间只取前两天，含端点', () => {
    const rows = filterOrders(
      SAMPLE_ORDERS,
      query({ dateFrom: '2026-11-01', dateTo: '2026-11-02' }),
    );
    expect(rows).toHaveLength(8);
  });

  it('搜索与筛选取「且」：物料命中的词再加状态条件', () => {
    const rows = filterOrders(
      SAMPLE_ORDERS,
      query({ q: '液压机', status: ['received'] }),
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.itemNames).toContain('液压机');
      expect(row.status).toBe('received');
    }
  });

  it('打样与现状的搜索列不同：现状搜不到物料名', () => {
    expect(filterOrders(SAMPLE_ORDERS, query({ q: '液压机' })).length).toBe(7);
    expect(
      filterOrders(SAMPLE_ORDERS, query({ q: '液压机', mode: 'current' })),
    ).toHaveLength(0);
  });

  it('现存量：批次有值，按批次片段能命中；数量区间与物料条件同时生效', () => {
    expect(filterStock(SAMPLE_STOCK, query({ q: '1101' }))).toHaveLength(2);
    for (const row of SAMPLE_STOCK) expect(row.batchNo).not.toBe('');
    const rows = filterStock(
      SAMPLE_STOCK,
      query({ qtyMin: '30', qtyMax: '47', itemIds: ['itm-1'] }),
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.itemId).toBe('itm-1');
      expect(Number(row.quantity)).toBeGreaterThanOrEqual(30);
      expect(Number(row.quantity)).toBeLessThanOrEqual(47);
    }
  });
});

describe('R-101 URL 与分页', () => {
  it('默认值不写进 URL；非默认的条件能原样读回', () => {
    expect(writeSampleQuery(query()).toString()).toBe('');
    const restored = readSampleQuery(
      new URLSearchParams(
        'view=stock&mode=current&q=PC-2026&status=draft%2Cordered&itemId=itm-1&warehouseId=wh-2&dateFrom=2026-11-01&dateTo=2026-11-30&qtyMin=1&qtyMax=10&hasBatch=true&page=2&pageSize=50&sort=quantity&order=desc',
      ),
    );
    expect(restored.view).toBe('stock');
    expect(restored.mode).toBe('current');
    expect(restored.q).toBe('PC-2026');
    expect(restored.status).toEqual(['draft', 'ordered']);
    expect(restored.itemIds).toEqual(['itm-1']);
    expect(restored.warehouseIds).toEqual(['wh-2']);
    expect(restored.dateFrom).toBe('2026-11-01');
    expect(restored.dateTo).toBe('2026-11-30');
    expect(restored.qtyMin).toBe('1');
    expect(restored.qtyMax).toBe('10');
    expect(restored.hasBatch).toBe(true);
    expect(restored.page).toBe(2);
    expect(restored.pageSize).toBe(50);
    expect(restored.sort).toBe('quantity');
    expect(restored.order).toBe('desc');
    expect(readSampleQuery(writeSampleQuery(restored)).q).toBe('PC-2026');
  });

  it('未知视图、非法页码与非法排序回默认值', () => {
    const restored = readSampleQuery(
      new URLSearchParams('view=unknown&page=-2&pageSize=7&sort=unit&order=up'),
    );
    expect(restored.view).toBe('orders');
    expect(restored.page).toBe(1);
    expect(restored.pageSize).toBe(DEFAULT_PAGE_SIZE);
    expect(restored.sort).toBe('orderDate');
    expect(restored.order).toBe('desc');
  });

  it('切视图清掉上一张列表特有的条件与搜索词', () => {
    const next = switchView(
      query({
        q: '钢板',
        status: ['draft'],
        supplierIds: ['sup-1'],
        amountMin: '1',
        page: 3,
      }),
      'stock',
    );
    expect(next.view).toBe('stock');
    expect(next.q).toBe('');
    expect(next.status).toEqual([]);
    expect(next.supplierIds).toEqual([]);
    expect(next.amountMin).toBe('');
    expect(next.page).toBe(1);
    expect(next.sort).toBe('itemCode');
    expect(next.order).toBe('asc');
  });

  it('排序与分页：按金额倒序后切页', () => {
    const sorted = sortRows(SAMPLE_ORDERS, 'amount', 'desc');
    expect(sorted[0]?.amount).toBe('7730.75');
    expect(pageSlice(sorted, 1, 20)).toHaveLength(20);
    expect(pageSlice(sorted, 3, 20)).toHaveLength(8);
  });
});

describe('R-101 第二版：档案多选、URL 逗号 id 与预设场景', () => {
  it('多选档案取「任一匹配」，与状态、日期、金额仍取「且」', () => {
    const suppliers = filterOrders(
      SAMPLE_ORDERS,
      query({ supplierIds: ['sup-1', 'sup-2'] }),
    );
    expect(suppliers).toHaveLength(16);
    for (const row of suppliers) {
      expect(['sup-1', 'sup-2']).toContain(row.supplierId);
    }
    const handlers = filterOrders(
      SAMPLE_ORDERS,
      query({ handlerUserIds: ['usr-1'] }),
    );
    expect(handlers).toHaveLength(12);
    for (const row of handlers) expect(row.handlerUserId).toBe('usr-1');
    const combined = filterOrders(
      SAMPLE_ORDERS,
      query({
        supplierIds: ['sup-1', 'sup-2'],
        status: ['ordered'],
      }),
    );
    expect(combined).toHaveLength(4);
    for (const row of combined) {
      expect(row.status).toBe('ordered');
      expect(['sup-1', 'sup-2']).toContain(row.supplierId);
    }
  });

  it('URL 多值 id：逗号分隔、去重、旧单值键仍认；空数组不写', () => {
    expect(
      readIdList(
        new URLSearchParams('supplierIds=sup-1%2Csup-2%2Csup-2'),
        'supplierIds',
      ),
    ).toEqual(['sup-1', 'sup-2']);
    expect(
      readIdList(
        new URLSearchParams('supplierId=sup-3'),
        'supplierIds',
        'supplierId',
      ),
    ).toEqual(['sup-3']);
    const params = new URLSearchParams();
    writeIdList(params, 'supplierIds', []);
    expect(params.toString()).toBe('');
    writeIdList(params, 'supplierIds', ['sup-1', 'sup-2']);
    expect(params.get('supplierIds')).toBe('sup-1,sup-2');
  });

  it('预设场景各套一组条件，结果条数与设计里的样例一致', () => {
    const expected = [3, 3, 4];
    ORDER_PRESETS.forEach((preset, index) => {
      const applied = applyPreset(query(), preset);
      expect(applied.page).toBe(1);
      expect(applied.q).toBe('');
      expect(filterOrders(SAMPLE_ORDERS, applied)).toHaveLength(
        expected[index] ?? 0,
      );
    });
    const first = applyPreset(
      query({ q: '液压机', status: ['draft'] }),
      ORDER_PRESETS[0]!,
    );
    expect(first.q).toBe('');
    expect(first.status).toEqual(['partial']);
    expect(first.supplierIds).toEqual(['sup-1', 'sup-2']);
    expect(first.dateFrom).toBe('2026-11-05');
    expect(first.dateTo).toBe('2026-11-12');
  });
});
