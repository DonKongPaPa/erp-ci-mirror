import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-019 复刻补齐（第三批）RS-ITM-011：物品加商品描述与图片文件 id 数组。
 *
 * 只加两个可空列，不回填、不改既有列；描述按纯文本存（待确认 1 取甲），
 * 换行原样保留；图片内容走 docFiles，`imageFileIds` 只存按显示顺序排列的
 * 文件 id，最多 6 个由服务端校验（待确认 2 取甲）。
 * `down` 按逆序删列。
 */
const migration: MigrationDefinition = defineMigration({
  name: '202612010050_item_media_description',
  async up({ builder }) {
    await builder.alterCollection('items', (collection) => {
      collection.text('description').nullable();
      collection.json('imageFileIds').nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('items', (collection) => {
      collection.dropField('imageFileIds');
      collection.dropField('description');
    });
  },
});

export default migration;
