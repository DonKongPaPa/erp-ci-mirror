import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R017-07 撤回：记「哪条角色授权被明确撤掉过」。
 *
 * 撤销标记必须留在库里，否则 upgrade-r017-followup-grants 重跑时按「本条授权在不在」
 * 又把 staff 的 items.view 加回来。只建这一张表；不建外键、不建 CHECK；down 只删这张表。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202611300010_grant_revocation_ledger',
  async up({ builder }) {
    await builder.createCollection('grantRevocationLedger', (collection) => {
      collection.string('key', { length: 128 }).notNull();
      collection.datetimeTz('revokedAt').notNull();
      collection.primary('key', { name: 'pk_grant_revocation_ledger' });
    });
  },
  async down({ builder }) {
    await builder.dropCollection('grantRevocationLedger');
  },
});

export default migration;
