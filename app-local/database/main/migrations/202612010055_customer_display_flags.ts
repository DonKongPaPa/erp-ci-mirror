import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * RS-CUS-009 客户行末「设为隐藏 / 推荐」的两个业务标记。
 *
 * 撞号重分配：053 归 sales-goals、054 归 settings-batch，本片顺延取 055。
 * 只加两列、可空、不设库级默认值、不回填：
 * - hiddenFromMall：列表与选择器是否隐藏（不是停用、不删数据）；
 * - isRecommended：业务推荐标记（不参与价格）。
 * 迁移前入库的老行两列都是 null，空着表示未设置。没有商城，列名保留旧系统语义，
 * 不做商城前台，也不给这两列加用户 / 账号信息（R-028、AGENTS.md 第 13 条）。
 * `down` 逆序删列。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612010055_customer_display_flags',
  async up({ builder }) {
    await builder.alterCollection('customers', (collection) => {
      collection.boolean('hiddenFromMall').nullable();
      collection.boolean('isRecommended').nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('customers', (collection) => {
      collection.dropField('isRecommended');
      collection.dropField('hiddenFromMall');
    });
  },
});

export default migration;
