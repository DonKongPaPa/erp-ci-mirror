import { defineSeed, type QueryAdapter } from '@nocobase/db';

import {
  REPORT_DEFINITIONS,
  type ReportDefinition,
} from '../../../server/providers/report-definitions.ts';

/**
 * RS-RPT-026 库存查询类：批次查询表、呆滞料查询表进报表目录。
 * 只把缺的 key 写进 reportDefinitions；已有的一个字不改，重跑不写。
 * 序列号查询表不做：本应用没有序列号数据（只有对账单快照的恒 null 占位列）。
 */
export const STOCK_QUERY_REPORT_KEYS = [
  'stock_batch_query',
  'stock_slow_moving_query',
] as const;

export const STOCK_QUERY_REPORT_DEFINITIONS: readonly ReportDefinition[] =
  REPORT_DEFINITIONS.filter((definition) =>
    (STOCK_QUERY_REPORT_KEYS as readonly string[]).includes(definition.key));

export async function persistStockQueryReports(
  query: QueryAdapter,
): Promise<{ inserted: readonly string[]; skipped: readonly string[] }> {
  const rows = await query.selectFrom('reportDefinitions').select(['key']).execute();
  const existing = new Set(rows.map((row) => String(row.key)));
  const inserted: string[] = [];
  const skipped: string[] = [];
  const now = new Date();
  for (const definition of STOCK_QUERY_REPORT_DEFINITIONS) {
    if (existing.has(definition.key)) {
      skipped.push(definition.key);
      continue;
    }
    await query.insertInto('reportDefinitions').values({
      id: definition.id, key: definition.key, titleKey: definition.titleKey,
      category: definition.category, dimensions: JSON.stringify(definition.dimensions),
      measures: JSON.stringify(definition.measures), columns: JSON.stringify(definition.columns),
      baseActions: JSON.stringify(definition.baseActions), source: definition.source,
      status: definition.status, createdAt: now, updatedAt: now,
    }).execute();
    inserted.push(definition.key);
  }
  return { inserted, skipped };
}

export default defineSeed({
  name: '202612030001_seed_stock_query_reports',
  async run({ query }) {
    await persistStockQueryReports(query);
  },
});
