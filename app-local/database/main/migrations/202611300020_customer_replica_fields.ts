import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * 复刻补齐（客户经营与销售 第 1 条）：客户档案与联系人补旧系统的字段。
 *
 * 只加可空列、不回填、不改已执行迁移。列名就是百卓导入的稳定来源键。
 * 绑定账号（R071-12）与通用自定义字段引擎（R071-03）按默认不做：customFields
 * 只是 {name,value} 的数组，没有字段定义表。附件沿用通用 docFiles 表。
 * `down` 只撤本片新增的列与索引。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611300020_customer_replica_fields',
  async up({ builder }) {
    await builder.alterCollection('customers', (collection) => {
      collection.string('tradeType', { length: 32 }).nullable();
      collection.string('alias', { length: 128 }).nullable();
      collection.string('website', { length: 255 }).nullable();
      collection.string('sourceCode', { length: 32 }).nullable();
      collection.string('levelCode', { length: 32 }).nullable();
      collection.string('sizeCode', { length: 32 }).nullable();
      collection.json('tagCodes').nullable();
      collection.string('legalPerson', { length: 128 }).nullable();
      collection.string('followUpStatusCode', { length: 32 }).nullable();
      collection.json('customFields').nullable();
      collection.datetimeTz('lastContactAt').nullable();
      collection.index('sourceCode', { name: 'ix_customers_source' });
      collection.index('levelCode', { name: 'ix_customers_level' });
      collection.index('followUpStatusCode', { name: 'ix_customers_follow_up_status' });
      collection.index('lastContactAt', { name: 'ix_customers_last_contact' });
    });
    await builder.alterCollection('contacts', (collection) => {
      collection.string('socialMediaType', { length: 32 }).nullable();
      collection.string('socialAccount', { length: 128 }).nullable();
      collection.string('department', { length: 128 }).nullable();
      collection.string('decisionRole', { length: 32 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('contacts', (collection) => {
      collection.dropField('socialMediaType');
      collection.dropField('socialAccount');
      collection.dropField('department');
      collection.dropField('decisionRole');
    });
    await builder.alterCollection('customers', (collection) => {
      collection.dropField('tradeType');
      collection.dropField('alias');
      collection.dropField('website');
      collection.dropField('sourceCode');
      collection.dropField('levelCode');
      collection.dropField('sizeCode');
      collection.dropField('tagCodes');
      collection.dropField('legalPerson');
      collection.dropField('followUpStatusCode');
      collection.dropField('customFields');
      collection.dropField('lastContactAt');
    });
  },
});

export default migration;
