import { defineSeed, type QueryAdapter } from '@nocobase/db';

import type { ReportColumn } from '../../../server/providers/report-definitions.ts';

/**
 * RS-FIN-019：给已存在的采2 采购订单跟踪汇总表补两列。
 *
 * 报表定义随种子入库、已执行的种子不改；老安装里 `purchase_tracking` 的 columns
 * 没有交付日期与超期天数，读定义时也只从代码常量补 filter / ref，不会补列。
 * 本种子只往已有行追加缺的两列，已有列一个字不改；重跑不写。
 */
export const PURCHASE_TRACKING_KEY = 'purchase_tracking';

export const PURCHASE_TRACKING_DELIVERY_COLUMNS: readonly ReportColumn[] = [
  { key: 'deliveryDate', labelKey: 'reporting.columns.deliveryDate', type: 'text', extra: true },
  { key: 'overdueDays', labelKey: 'reporting.columns.overdueDays', type: 'text', extra: true },
];

export async function persistPurchaseTrackingDeliveryColumns(
  query: QueryAdapter,
): Promise<{ added: readonly string[]; skipped: readonly string[] }> {
  const row = await query.selectFrom('reportDefinitions')
    .select(['id', 'columns'])
    .where('key', '=', PURCHASE_TRACKING_KEY)
    .executeTakeFirst();
  if (row === undefined) {
    return { added: [], skipped: PURCHASE_TRACKING_DELIVERY_COLUMNS.map((column) => column.key) };
  }
  const stored = JSON.parse(String(row.columns)) as ReportColumn[];
  const present = new Set(stored.map((column) => column.key));
  const missing = PURCHASE_TRACKING_DELIVERY_COLUMNS.filter((column) => !present.has(column.key));
  if (missing.length === 0) {
    return {
      added: [],
      skipped: PURCHASE_TRACKING_DELIVERY_COLUMNS.map((column) => column.key),
    };
  }
  await query.updateTable('reportDefinitions')
    .set({
      columns: JSON.stringify([...stored, ...missing]),
      updatedAt: new Date(),
    })
    .where('id', '=', row.id)
    .execute();
  return {
    added: missing.map((column) => column.key),
    skipped: PURCHASE_TRACKING_DELIVERY_COLUMNS
      .filter((column) => present.has(column.key))
      .map((column) => column.key),
  };
}

export default defineSeed({
  name: '202612040002_seed_purchase_tracking_delivery_columns',
  async run({ query }) {
    await persistPurchaseTrackingDeliveryColumns(query);
  },
});
