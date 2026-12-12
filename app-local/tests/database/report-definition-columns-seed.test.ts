// @vitest-environment node
import type { QueryAdapter } from '@nocobase/db';
import { expect } from 'vitest';

import purchaseTrackingColumnsSeed, {
  persistPurchaseTrackingDeliveryColumns,
  PURCHASE_TRACKING_DELIVERY_COLUMNS,
  PURCHASE_TRACKING_KEY,
} from '../../database/main/seeds/202612040002_seed_purchase_tracking_delivery_columns.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * RS-FIN-019：老安装的采2 定义在 reportDefinitions 里没有交付日期与超期天数两列。
 * 新种子只追加缺的列，已有列与值一个字不改；重跑不写。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

interface StoredColumn {
  readonly key: string;
  readonly [key: string]: unknown;
}

const columnsOf = async (query: QueryAdapter): Promise<StoredColumn[]> => {
  const row = await query.selectFrom('reportDefinitions')
    .select(['columns']).where('key', '=', PURCHASE_TRACKING_KEY).executeTakeFirstOrThrow();
  return JSON.parse(String(row.columns)) as StoredColumn[];
};

test('RS-FIN-019：新装时采2 定义已带交付日期与超期天数，种子重跑不写', async ({ connection }) => {
  expect(purchaseTrackingColumnsSeed.name)
    .toBe('202612040002_seed_purchase_tracking_delivery_columns');
  const columns = await columnsOf(connection.query);
  expect(columns.filter((column) =>
    PURCHASE_TRACKING_DELIVERY_COLUMNS.some((extra) => extra.key === column.key)))
    .toMatchObject(PURCHASE_TRACKING_DELIVERY_COLUMNS.map((column) => ({
      key: column.key, labelKey: column.labelKey, type: column.type, extra: true,
    })));
  expect(await persistPurchaseTrackingDeliveryColumns(connection.query)).toEqual({
    added: [], skipped: ['deliveryDate', 'overdueDays'],
  });
});

test('RS-FIN-019：老定义的已有列不动，只追加缺的两列；重跑不写', async ({ connection }) => {
  const before = await columnsOf(connection.query);
  const old = before.filter((column) =>
    !PURCHASE_TRACKING_DELIVERY_COLUMNS.some((extra) => extra.key === column.key));
  expect(old.length).toBe(before.length - 2);
  await connection.query.updateTable('reportDefinitions')
    .set({ columns: JSON.stringify(old) })
    .where('key', '=', PURCHASE_TRACKING_KEY).execute();

  expect(await persistPurchaseTrackingDeliveryColumns(connection.query)).toEqual({
    added: ['deliveryDate', 'overdueDays'], skipped: [],
  });
  const after = await columnsOf(connection.query);
  expect(after.slice(0, old.length)).toEqual(old);
  expect(after.slice(old.length)).toMatchObject([
    { key: 'deliveryDate', labelKey: 'reporting.columns.deliveryDate', type: 'text', extra: true },
    { key: 'overdueDays', labelKey: 'reporting.columns.overdueDays', type: 'text', extra: true },
  ]);

  expect(await persistPurchaseTrackingDeliveryColumns(connection.query)).toEqual({
    added: [], skipped: ['deliveryDate', 'overdueDays'],
  });
  expect(await columnsOf(connection.query)).toEqual(after);
});
