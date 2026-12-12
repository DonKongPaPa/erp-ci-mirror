// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { describe, expect } from 'vitest';

/**
 * 复刻补齐 第 6 条：只钉 202611300013 给 workReports 新增的三列与索引，
 * 不枚举整张表；down 后这三列与索引必须消失。
 */
const sources = [
  {
    packageName: 'work-report-columns-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

describe('R-023 复刻补齐 报工三列迁移', () => {
  describeMigration('202611300013_add_work_report_fields', {
    sources,
    up: async ({ expectCollection }) => {
      const reports = await expectCollection('workReports').toExist();
      for (const field of ['workCenterId', 'equipment', 'inspectionStatus']) {
        expect(Object.keys(reports.fields), `${field} 应存在`).toContain(field);
      }
      await expectCollection('workReports').toHaveIndex(['workCenterId']);
    },
    down: async ({ expectCollection }) => {
      const reports = await expectCollection('workReports').toExist();
      for (const field of ['workCenterId', 'equipment', 'inspectionStatus']) {
        expect(Object.keys(reports.fields), `${field} 应已删除`).not.toContain(field);
      }
    },
  });

  // RS-MFG-013：设备列已在上一支迁移建过，这一支只补备注列。
  describeMigration('202612040002_add_work_report_note', {
    sources,
    up: async ({ expectCollection }) => {
      await expectCollection('workReports').toExist();
      await expectCollection('workReports').toHaveField('note', {
        type: 'string',
        nullable: true,
      });
    },
    down: async ({ expectCollection }) => {
      await expectCollection('workReports').toExist();
      await expectCollection('workReports').not.toHaveField('note');
    },
  });
});
