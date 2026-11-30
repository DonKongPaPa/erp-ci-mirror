// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { describe, expect } from 'vitest';

/**
 * 复刻补齐 第 5 条：只钉 202611300012 新增的五列与来源键唯一约束，
 * down 必须能真正回滚（唯一约束要按约束名删，不能用 dropIndex）。
 */
const sources = [
  {
    packageName: 'work-order-fields-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];
const NEW_FIELDS = ['name', 'plannedStartAt', 'plannedEndAt', 'ownerUserId', 'sourceKey'];

describe('R-023 复刻补齐 工单新列迁移', () => {
  describeMigration('202611300012_add_work_order_fields', {
    sources,
    up: async ({ expectCollection }) => {
      const orders = await expectCollection('workOrders').toExist();
      for (const field of NEW_FIELDS) {
        expect(Object.keys(orders.fields), `${field} 应存在`).toContain(field);
      }
      await expectCollection('workOrders').toHaveIndex(['sourceKey'], { unique: true });
    },
    down: async ({ expectCollection }) => {
      const orders = await expectCollection('workOrders').toExist();
      for (const field of NEW_FIELDS) {
        expect(Object.keys(orders.fields), `${field} 应已删除`).not.toContain(field);
      }
    },
  });
});
