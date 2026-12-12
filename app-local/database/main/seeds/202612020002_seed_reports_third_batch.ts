import { defineSeed, type QueryAdapter } from '@nocobase/db';

import {
  REPORT_DEFINITIONS,
  type ReportDefinition,
} from '../../../server/providers/report-definitions.ts';

/**
 * 报表中心第三批：RS-RPT-019 客户流失预警、RS-RPT-025 生产类三张（旧系统列头读到）。
 * 定义仍是代码常量，种子只把缺的 key 写进 reportDefinitions；按 key 判在不在，
 * 已有的一个字不改，重跑不写。成本类不在这里（R-105 未定案，只有列骨架）。
 */
export const THIRD_BATCH_REPORT_KEYS = [
  'customer_churn_warning',
  'defect_analysis',
  'maintenance_task_detail',
  'production_cost_analysis',
] as const;

export const THIRD_BATCH_REPORT_DEFINITIONS: readonly ReportDefinition[] =
  REPORT_DEFINITIONS.filter((definition) =>
    (THIRD_BATCH_REPORT_KEYS as readonly string[]).includes(definition.key));

export async function persistReportThirdBatch(
  query: QueryAdapter,
): Promise<{ inserted: readonly string[]; skipped: readonly string[] }> {
  const rows = await query.selectFrom('reportDefinitions').select(['key']).execute();
  const existing = new Set(rows.map((row) => row.key));
  const inserted: string[] = [];
  const skipped: string[] = [];
  const now = new Date();
  for (const definition of THIRD_BATCH_REPORT_DEFINITIONS) {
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
  name: '202612020002_seed_reports_third_batch',
  async run({ query }) {
    await persistReportThirdBatch(query);
  },
});
