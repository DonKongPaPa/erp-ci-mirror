import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-137 第一片：更正申请表加 `appliedAt`（时间，可空）。
 *
 * 批准后回写原单的时刻；本片之前已批准的更正都是「只记一笔、没改原单」，
 * 这一列保持空，界面据此区分「已回写」与「仅记录，未改单据」。不回填存量行；
 * `down` 删这一列。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612220003_document_corrections_applied_at',
  async up({ builder }) {
    await builder.alterCollection('documentCorrections', (collection) => {
      collection.datetimeTz('appliedAt').nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('documentCorrections', (collection) => {
      collection.dropField('appliedAt');
    });
  },
});

export default migration;
