import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * RS-CUS-013 / RS-PUR-012 / RS-PUR-007：往来双方的绑定账号历史记录，以及供应商的行末状态标记。
 *
 * 只加可空列、不设库级默认值、不回填，不改任何已执行迁移：
 * - customers.legacyAccount / suppliers.legacyAccount：旧系统「绑定百卓账号」的外部账号标识，
 *   纯文本记录，不对接百卓、不校验、不联动、不存凭据；
 * - suppliers.hiddenFromMall / suppliers.isRecommended：与客户的同名两列同语义，分别记
 *   列表与选择器是否隐藏、业务推荐标记；空值表示未设置。
 * 商城访问权限涉及外部账号面，按 AGENTS.md 第 13 条另走设计门，本迁移不加列。
 * `down` 逆序删列。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612010064_partner_legacy_account_and_supplier_flags',
  async up({ builder }) {
    await builder.alterCollection('customers', (collection) => {
      collection.string('legacyAccount', { length: 128 }).nullable();
    });
    await builder.alterCollection('suppliers', (collection) => {
      collection.string('legacyAccount', { length: 128 }).nullable();
      collection.boolean('hiddenFromMall').nullable();
      collection.boolean('isRecommended').nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('suppliers', (collection) => {
      collection.dropField('isRecommended');
      collection.dropField('hiddenFromMall');
      collection.dropField('legacyAccount');
    });
    await builder.alterCollection('customers', (collection) => {
      collection.dropField('legacyAccount');
    });
  },
});

export default migration;
