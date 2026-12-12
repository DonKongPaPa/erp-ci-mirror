import type { QueryAdapter } from '@nocobase/db';
import { defineSeed } from '@nocobase/db';
import { REPORT_DEFINITIONS } from '../../../server/providers/report-definitions.ts';

/** R-086 第 8 条：目标完成情况报表定义补种；只插缺的 key，幂等、不动已执行种子。 */
export const TARGET_REPORT_KEY = 'sales_target_completion';
export async function persistTargetReport(query: QueryAdapter): Promise<{ inserted: string[]; skipped: string[] }> {
  const definition = REPORT_DEFINITIONS.find((d) => d.key === TARGET_REPORT_KEY);
  if (definition === undefined) return { inserted: [], skipped: [] };
  const rows = await query.selectFrom('reportDefinitions').select(['key']).execute();
  if (rows.some((row) => String(row.key) === TARGET_REPORT_KEY)) return { inserted: [], skipped: [TARGET_REPORT_KEY] };
  const now = new Date();
  await query.insertInto('reportDefinitions').values({
    id: definition.id, key: definition.key, titleKey: definition.titleKey,
    category: definition.category, dimensions: JSON.stringify(definition.dimensions),
    measures: JSON.stringify(definition.measures), columns: JSON.stringify(definition.columns),
    baseActions: JSON.stringify(definition.baseActions), source: definition.source,
    status: definition.status, createdAt: now, updatedAt: now,
  }).execute();
  return { inserted: [TARGET_REPORT_KEY], skipped: [] };
}
export default defineSeed({ name: '202612020003_seed_sales_target_completion_report', async run({ query }) { await persistTargetReport(query); } });
