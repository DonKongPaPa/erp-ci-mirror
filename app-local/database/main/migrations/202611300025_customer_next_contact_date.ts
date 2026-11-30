import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * 复刻补齐（客户经营与销售 第 3 条）：客户表补「下次联系日期」。
 *
 * 主会话裁决的号段：本片用 025；只加可空列、不回填。写入侧是联系记录事务：
 * 新建记录带了 nextContactAt 时同步到这一列，供「今日拟跟进」按天筛。
 * `down` 只删这一列。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611300025_customer_next_contact_date',
  async up({ builder }) {
    await builder.alterCollection('customers', (collection) => {
      collection.datetimeTz('nextContactDate').nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('customers', (collection) => {
      collection.dropField('nextContactDate');
    });
  },
});

export default migration;
