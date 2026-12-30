import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-022 补记「退货之后订单的口径」：销售订单明细加 returnedQty（退货数量），
 * 与 shippedQty（已发数量）分开记。迁移带一步幂等的数据修正：
 * 从已过账、原因为 sales_return 的入库单明细回算 returned_qty，
 * 并把之前被退货冲减的 shipped_qty 补回去。
 *
 * 修正公式用「新回算值 − 当前 returned_qty」作为补回差额：
 * 第一次跑 returned_qty 默认 0，补回全部退货数量；重复跑差值为 0，不改动。
 * down 先把补回的数量从 shipped_qty 撤回，再删列。
 */
export const RETURNED_QTY_CORRECTION_SQL = `
with returned as (
  select l.id,
         coalesce((
           select sum(dl.qty)
             from stock_doc_lines dl
             join stock_docs d on d.id = dl.doc_id
            where d.source_type = 'sales_order'
              and d.source_id = l.order_id
              and d.status = 'posted'
              and d.reason = 'sales_return'
              and dl.item_id = l.item_id
         ), 0) as returned_qty
    from sales_order_lines l
)
update sales_order_lines l
   set shipped_qty = l.shipped_qty + r.returned_qty - coalesce(l.returned_qty, 0),
       returned_qty = r.returned_qty
  from returned r
 where r.id = l.id
`;

const migration: MigrationDefinition = defineMigration({
  name: '202612220007_sales_order_lines_returned_qty',
  async up({ builder, connection }) {
    await builder.alterCollection('salesOrderLines', (collection) => {
      collection.decimal('returnedQty', { precision: 18, scale: 4 }).notNull().defaultTo(0);
    });
    const knex = await connection.client<{ raw(sql: string, bindings?: unknown[]): Promise<unknown> }>();
    await knex.raw(RETURNED_QTY_CORRECTION_SQL);
  },
  async down({ builder, connection }) {
    const knex = await connection.client<{ raw(sql: string, bindings?: unknown[]): Promise<unknown> }>();
    await knex.raw(
      `update sales_order_lines
          set shipped_qty = shipped_qty - returned_qty
        where returned_qty <> 0`,
    );
    await builder.alterCollection('salesOrderLines', (collection) => {
      collection.dropField('returnedQty');
    });
  },
});

export default migration;
