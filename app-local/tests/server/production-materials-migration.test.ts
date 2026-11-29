// @vitest-environment node
import { expect } from 'vitest';
import type { Knex } from 'knex';

import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-020 加片三：迁移 202611260038 在真 Postgres 上的列、主键与索引。
 * 八种原因枚举与既有过账测试由原库存测试守着，这里只钉本片新增的结构。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Column = { column_name: string; data_type: string; is_nullable: string; column_default: string | null };
type Constraint = { name: string; definition: string };

test('R-020 加片三：四张新表的列与主键、回链列和索引逐项钉住', async ({ connection }) => {
  const knex = await connection.client<Knex>();
  const columns = async (table: string): Promise<Column[]> =>
    await knex('information_schema.columns')
      .select('column_name', 'data_type', 'is_nullable', 'column_default')
      .where({ table_name: table })
      .whereRaw('table_schema = current_schema()')
      .orderBy('column_name', 'asc');

  expect((await columns('production_issue_docs')).map((row) => row.column_name).sort()).toEqual([
    'created_at', 'created_by_id', 'doc_no', 'id', 'issue_date', 'remark',
    'status', 'updated_at', 'warehouse_id', 'work_order_id',
  ]);
  expect((await columns('production_issue_lines')).map((row) => row.column_name).sort()).toEqual([
    'batch_no', 'bom_node_id', 'id', 'issue_id', 'item_id', 'note',
    'over_issued', 'planned_qty', 'qty', 'warehouse_id',
  ]);
  expect((await columns('material_return_docs')).map((row) => row.column_name).sort()).toEqual([
    'created_at', 'created_by_id', 'doc_no', 'id', 'remark', 'return_date',
    'status', 'updated_at', 'warehouse_id', 'work_order_id',
  ]);
  expect((await columns('material_return_lines')).map((row) => row.column_name).sort()).toEqual([
    'id', 'issue_line_id', 'item_id', 'note', 'qty', 'return_id',
  ]);
  const qty = (await columns('production_issue_lines')).find((row) => row.column_name === 'qty');
  expect(qty?.data_type).toBe('numeric');
  expect(await knex('information_schema.columns')
    .where({ table_name: 'production_issue_lines', column_name: 'qty', numeric_scale: 4 }).first())
    .toBeDefined();

  const keys = async (table: string): Promise<Constraint[]> => await knex.raw<{
    rows: Constraint[];
  }>(
    `select conname as name, pg_get_constraintdef(oid) as definition
       from pg_constraint where conrelid = ?::regclass and contype in ('p', 'u')`,
    [table],
  ).then((result) => result.rows);
  expect((await keys('production_issue_docs')).map((row) => row.name).sort()).toEqual([
    'pk_production_issue_docs', 'uq_production_issue_docs_doc_no',
  ]);
  expect((await keys('material_return_docs')).map((row) => row.name).sort()).toEqual([
    'pk_material_return_docs', 'uq_material_return_docs_doc_no',
  ]);
  expect((await keys('material_return_lines')).map((row) => row.name)).toEqual([
    'pk_material_return_lines',
  ]);

  const indexes = async (table: string): Promise<string[]> => await knex('pg_indexes')
    .where({ tablename: table }).whereRaw('schemaname = current_schema()').pluck('indexname');
  expect(await indexes('production_issue_docs')).toContain('ix_production_issue_docs_wo');
  expect(await indexes('production_issue_lines')).toContain('ix_production_issue_lines_issue');
  expect(await indexes('material_return_docs')).toContain('ix_material_return_docs_wo');
  expect(await indexes('material_return_lines')).toEqual(
    expect.arrayContaining(['ix_material_return_lines_return', 'ix_material_return_lines_issue_line']),
  );

  const stockDocColumns = (await columns('stock_docs')).map((row) => row.column_name);
  for (const name of ['work_order_id', 'production_issue_id', 'material_return_id']) {
    expect(stockDocColumns, `stock_docs 缺 ${name}`).toContain(name);
  }
  expect((await columns('stock_doc_lines')).map((row) => row.column_name))
    .toContain('issue_line_id');
});
