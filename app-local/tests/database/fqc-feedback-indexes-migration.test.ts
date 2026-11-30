// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { describe } from 'vitest';

/**
 * R-008 S2b：迁移 A 的索引部分。只断言本片新增的两个复合索引；
 * `purgedAt` 列属于 S4，不在这里。describeMigration 的再 apply 守重复执行无害。
 */
const sources = [
  {
    packageName: 'fqc-feedback-indexes-migration-test',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

describe('R-008 S2b：fqcFeedbackFiles 两个复合索引', () => {
  describeMigration('202611300008_fqc_feedback_files_indexes', {
    sources,
    before: async ({ expectCollection }) => {
      await expectCollection('fqcFeedbackFiles').not.toHaveIndex(['ownerId', 'feedbackId']);
      await expectCollection('fqcFeedbackFiles').not.toHaveIndex(['feedbackId', 'createdAt']);
    },
    up: async ({ expectCollection }) => {
      await expectCollection('fqcFeedbackFiles').toHaveIndex(['ownerId', 'feedbackId']);
      await expectCollection('fqcFeedbackFiles').toHaveIndex(['feedbackId', 'createdAt']);
    },
    down: async ({ expectCollection }) => {
      await expectCollection('fqcFeedbackFiles').not.toHaveIndex(['ownerId', 'feedbackId']);
      await expectCollection('fqcFeedbackFiles').not.toHaveIndex(['feedbackId', 'createdAt']);
    },
  });
});
