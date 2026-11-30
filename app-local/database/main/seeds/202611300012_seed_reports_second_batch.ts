import { defineSeed, type QueryAdapter } from '@nocobase/db';

import {
  REPORT_DEFINITIONS,
  type ReportDefinition,
} from '../../../server/providers/report-definitions.ts';

/**
 * R-078 复刻补齐：报表中心第二批 4 张（RS-RPT-009 / 011 / 015）。
 *
 * 定义仍是代码常量（`server/providers/report-definitions.ts`），种子只负责把缺的写进
 * `reportDefinitions`；按 key 判在不在，已有的一个字不改，重跑不写。
 * 本批不新增授权：入口四动作与各角色在 R-078 第一批的种子里已补齐。
 */
export const SECOND_BATCH_REPORT_KEYS = [
  'purchase_summary_by_item',
  'purchase_price_trend',
  'sales_summary_by_item',
  'sales_summary_by_salesperson',
] as const;

export const SECOND_BATCH_REPORT_DEFINITIONS: readonly ReportDefinition[] =
  REPORT_DEFINITIONS.filter((definition) =>
    (SECOND_BATCH_REPORT_KEYS as readonly string[]).includes(definition.key));

export async function persistReportSecondBatch(
  query: QueryAdapter,
): Promise<{ inserted: readonly string[]; skipped: readonly string[] }> {
  const rows = await query.selectFrom('reportDefinitions').select(['key']).execute();
  const existing = new Set(rows.map((row) => row.key));
  const inserted: string[] = [];
  const skipped: string[] = [];
  const now = new Date();
  for (const definition of SECOND_BATCH_REPORT_DEFINITIONS) {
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
  name: '202611300012_seed_reports_second_batch',
  async run({ query }) {
    await persistReportSecondBatch(query);
  },
});
