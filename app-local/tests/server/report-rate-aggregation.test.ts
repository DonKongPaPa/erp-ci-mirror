// @vitest-environment node
import type { DatabaseManager } from '@nocobase/db';
import { expect } from 'vitest';

import { createStandaloneServer } from '../../server/standalone.js';
import {
  DatabaseReportEngine,
  type LoadedDefinition,
  type ReportEngineServices,
  type RunReportInput,
} from '../../server/providers/report-engine.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * 比率类度量分组聚合：真引擎 + 真 Postgres 连接，源行直接注入。
 * #899 未合时采购行把 qualifiedRate 写死为 0，走 HTTP 造不出 90/100 的两行，
 * 所以这里替换引擎的 source，只测分组那一段；其它取数照旧由 reports-*.test.ts 覆盖。
 * 数据全部编造，不含客户与人员信息。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;

type SourceRow = Record<string, string | number | boolean | null>;
const allows = async (): Promise<boolean> => true;

const definition = (measures: readonly string[]): LoadedDefinition => ({
  id: 'report-rate-agg-test',
  key: 'rate_aggregation_fixture',
  titleKey: 'reporting.titles.rate_aggregation_fixture',
  category: 'purchase',
  dimensions: ['date'],
  measures: [...measures],
  columns: [
    { key: 'date', labelKey: 'reporting.columns.date', type: 'text' },
    ...measures.map((key) => ({
      key, labelKey: `reporting.columns.${key}`, type: 'number' as const,
    })),
  ],
  baseActions: [],
  source: 'rateRows',
  status: 'active',
});

async function grouped(
  database: DatabaseManager,
  rows: readonly SourceRow[],
  measures: readonly string[],
): Promise<readonly SourceRow[]> {
  const services = {
    database,
    orderReader: {}, stockReader: {}, stockReports: {}, financeReader: {},
    reconciliationReader: {}, orderLedger: {}, returnsReader: {}, inspectionReader: {},
    quotationReader: {},
  } as unknown as ReportEngineServices;
  const engine = new DatabaseReportEngine(services);
  (engine as unknown as { sources: Record<string, () => Promise<readonly SourceRow[]>> }).sources = {
    rateRows: async () => rows,
  };
  const input: RunReportInput = {
    filters: {}, dimensions: ['date'], measures: [...measures], page: 1, pageSize: 50,
  };
  const table = await engine.table(definition(measures), input, allows);
  return table.rows;
}

test('合格率两行按合格数/总数加权：90/100 + 80/100 = 0.85，不是 1.7', async ({ database }) => {
  const rows = [
    { date: '2026-12-01', qualifiedRate: 0.9, qualifiedQty: 90, unqualifiedQty: 10 },
    { date: '2026-12-01', qualifiedRate: 0.8, qualifiedQty: 80, unqualifiedQty: 20 },
  ];
  const result = await grouped(database, rows, ['qualifiedRate']);
  expect(result).toHaveLength(1);
  expect(result[0]?.qualifiedRate).toBe(0.85);
}, TIMEOUT);

test('合格率单行 90/100 仍是 0.9，不变相翻倍', async ({ database }) => {
  const rows = [
    { date: '2026-12-01', qualifiedRate: 0.9, qualifiedQty: 90, unqualifiedQty: 10 },
  ];
  const result = await grouped(database, rows, ['qualifiedRate']);
  expect(result).toHaveLength(1);
  expect(result[0]?.qualifiedRate).toBe(0.9);
}, TIMEOUT);

test('税率是行属性：同组一致取值，不一致标 null，不相加也不按金额加权', async ({ database }) => {
  const same = await grouped(database, [
    { date: '2026-12-01', taxRate: 0.13, amount: 1000 },
    { date: '2026-12-01', taxRate: 0.13, amount: 2000 },
  ], ['taxRate']);
  expect(same).toHaveLength(1);
  expect(same[0]?.taxRate).toBe(0.13);

  const mixed = await grouped(database, [
    { date: '2026-12-01', taxRate: 0.13 },
    { date: '2026-12-01', taxRate: 0.09 },
  ], ['taxRate']);
  expect(mixed).toHaveLength(1);
  expect(mixed[0]?.taxRate).toBeNull();
}, TIMEOUT);

test('累计占比是顺序相关的属性：分组取组内第一行，不相加', async ({ database }) => {
  const rows = [
    { date: '2026-12-01', cumulativeRate: 30 },
    { date: '2026-12-01', cumulativeRate: 80 },
  ];
  const result = await grouped(database, rows, ['cumulativeRate']);
  expect(result).toHaveLength(1);
  expect(result[0]?.cumulativeRate).toBe(30);
}, TIMEOUT);

test('缺陷率多行缺分母计数时给 null，不拿第一行的率冒充整组', async ({ database }) => {
  // defectAnalysis 源输出 defectQty，但没输出 inspectionQty：拿不到分母就算不出加权平均。
  // 取第一行会误导（首行 100%、其余全不合格也会显示 100%），所以宁可给 null（界面「—」）。
  const rows = [
    { date: '2026-12-01', defectRate: 1, defectQty: 100 },
    { date: '2026-12-01', defectRate: 0, defectQty: 1 },
  ];
  const result = await grouped(database, rows, ['defectRate']);
  expect(result).toHaveLength(1);
  expect(result[0]?.defectRate).toBeNull();
}, TIMEOUT);

test('缺陷率单行没有计数时保留它自己的率——没有分组就没有冒充', async ({ database }) => {
  const rows = [
    { date: '2026-12-01', defectRate: 0.9, defectQty: 90 },
  ];
  const result = await grouped(database, rows, ['defectRate']);
  expect(result).toHaveLength(1);
  expect(result[0]?.defectRate).toBe(0.9);
}, TIMEOUT);

test('缺陷率源行带分子分母计数时才走加权：90/100 + 80/100 = 0.85', async ({ database }) => {
  const rows = [
    { date: '2026-12-01', defectRate: 0.9, defectQty: 90, inspectionQty: 100 },
    { date: '2026-12-01', defectRate: 0.8, defectQty: 80, inspectionQty: 100 },
  ];
  const result = await grouped(database, rows, ['defectRate']);
  expect(result).toHaveLength(1);
  expect(result[0]?.defectRate).toBe(0.85);
}, TIMEOUT);
