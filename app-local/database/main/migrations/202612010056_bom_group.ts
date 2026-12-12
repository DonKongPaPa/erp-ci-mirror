import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * RS-ITM-024：BOM 加一个可空的分组码，指向业务字典里 `bom_group` 的一行。
 *
 * 字典类型本身已由 R-072 建好（BIZ_DICT_TYPES 含 bom_group，分类管理页早有该页签），
 * 这里只给 boms 加一列承载「BOM 表单可选分组」，不建新表、不建外键、不回填历史 BOM。
 * 号段：`202612010053` 已由主线的 `sales_goals` 占用并已执行；`054` / `055` 分别留给 settings-batch 与 customers-batch，本片排序第四取 `056`。
 * `down` 只删这一列；字典里的取值不动。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612010056_bom_group',
  async up({ builder }) {
    await builder.alterCollection('boms', (collection) => {
      collection.string('groupCode', { length: 64 }).nullable();
      collection.index('groupCode', { name: 'ix_boms_group' });
    });
  },
  async down({ builder }) {
    await builder.alterCollection('boms', (collection) => {
      collection.dropField('groupCode');
    });
  },
});

export default migration;
