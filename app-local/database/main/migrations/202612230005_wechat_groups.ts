import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-001 S1：微信群客户对应表与只追加的变更记录表。
 *
 * 两张新表，不改既有表（`fqcMessages.senderGroupId` 属于 S4，届时单独一条迁移）：
 * - `fqcWechatGroups`：群与客户的对应关系。`channel` 固定 `wechat`；
 *   `(channel, groupExternalId)` 唯一；`status` 建索引；停用不删除。
 * - `fqcWechatGroupChanges`：只追加的变更记录，`groupId` 建索引。
 *
 * 时间列不带时区，与 `fqcMessages` 一致；外键不建，与本项目其余业务表一致。
 * 不建删除入口；`down` 按相反顺序删掉两张表。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612230005_wechat_groups',
  async up({ builder }) {
    await builder.createCollection('fqcWechatGroups', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('channel', { length: 32 }).notNull();
      collection.string('groupExternalId', { length: 128 }).notNull();
      collection.string('customerName', { length: 128 }).notNull();
      collection.string('status', { length: 16 }).notNull().defaultTo('active');
      collection.text('note').nullable();
      collection.string('createdBy', { length: 64 }).notNull();
      collection.datetime('createdAt').notNull();
      collection.string('updatedBy', { length: 64 }).notNull();
      collection.datetime('updatedAt').notNull();
      collection.primary('id', { name: 'pk_fqc_wechat_groups' });
      collection.unique(['channel', 'groupExternalId'], {
        name: 'uq_fqc_wechat_groups_channel_group',
      });
      collection.index('status', { name: 'ix_fqc_wechat_groups_status' });
    });

    await builder.createCollection('fqcWechatGroupChanges', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('groupId', { length: 64 }).notNull();
      collection.string('field', { length: 64 }).notNull();
      collection.text('oldValue').nullable();
      collection.text('newValue').nullable();
      collection.string('changedBy', { length: 64 }).notNull();
      collection.datetime('changedAt').notNull();
      collection.primary('id', { name: 'pk_fqc_wechat_group_changes' });
      collection.index('groupId', { name: 'ix_fqc_wechat_group_changes_group' });
    });
  },
  async down({ builder }) {
    await builder.dropCollection('fqcWechatGroupChanges');
    await builder.dropCollection('fqcWechatGroups');
  },
});

export default migration;
