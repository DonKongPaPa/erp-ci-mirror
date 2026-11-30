// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { describe, expect } from 'vitest';

const sources = [
  {
    packageName: 'work-time-settings-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

describe('R-023 复刻补齐 工作时间表迁移', () => {
  describeMigration('202611300018_add_work_time_settings', {
    sources,
    up: async ({ expectCollection }) => {
      const table = await expectCollection('workTimeSettings').toExist();
      expect(Object.keys(table.fields).sort()).toEqual([
        'active', 'code', 'createdAt', 'id', 'updatedAt', 'workTime', 'workdays',
      ].sort());
      expect(table.primaryKey).toEqual(['id']);
      await expectCollection('workTimeSettings').toHaveIndex(['code'], { unique: true });
    },
    down: async ({ expectCollection }) => {
      await expectCollection('workTimeSettings').not.toExist();
    },
  });
});
