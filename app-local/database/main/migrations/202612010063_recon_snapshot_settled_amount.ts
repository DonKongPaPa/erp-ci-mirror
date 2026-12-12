import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * 用户 2026-12-03 裁决：对账单逐单写明核销金额，推翻按快照金额推算每单金额的做法。
 * 只给 reconSnapshotLines 加一个可空列；迁移前建的快照行该列是 null（表示不回写该订单）。
 * 金额是逐单明确申报的数，不再由服务端按占比推算。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612010063_recon_snapshot_settled_amount',
  async up({ builder }) {
    await builder.alterCollection('reconSnapshotLines', (collection) => {
      collection.decimal('settledAmount', { precision: 18, scale: 2 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('reconSnapshotLines', (collection) => {
      collection.dropField('settledAmount');
    });
  },
});

export default migration;
