import { defineMigration, type MigrationDefinition } from '@nocobase/db';

/**
 * R-147 数据修正：对齐「请购单仍是草稿且 approvalId 为空，但已有在途审批单」的旧演示数据。
 *
 * 旧版演示数据注入器直接 `POST /approvals` 建审批单，没有走请购单的 submit 端点，
 * 于是原单留在 draft / approvalId=null，部门主管待办里却出现一条在途审批。
 * 这里把这类单据对齐到它已有的在途审批单（status=approving、approval_id 写回），
 * 不新建、不删除审批单，也不改审批人；没有在途审批单、已关联、非草稿或终态审批的行不动。
 *
 * 幂等：条件限定 status='draft' 且 approval_id is null，重复执行不改动任何行。
 * 新数据由 inject.mjs 改走业务提交端点（审批单与 approvalId 同事务），不再产生这类不一致。
 * down 不自动回退数据（回退会把已关联在途审批的单据改回草稿，造成新的不一致）。
 */
export const ALIGN_SEED_APPROVAL_DOCS_SQL = `
update purchase_requests r
   set status = 'approving',
       approval_id = a.id,
       updated_at = now()
  from (
    select distinct on (data_key) id, data_key
      from approvals
     where collection_name = 'purchaseRequests'
       and status in ('submitted', 'processing')
     order by data_key, created_at asc, id asc
  ) a
 where a.data_key = r.id
   and r.status = 'draft'
   and r.approval_id is null
`;

const migration: MigrationDefinition = defineMigration({
  name: '202612230007_align_seed_approval_docs',
  async up({ connection }) {
    const knex = await connection.client<{
      raw(sql: string, bindings?: unknown[]): Promise<unknown>;
    }>();
    await knex.raw(ALIGN_SEED_APPROVAL_DOCS_SQL);
  },
  async down() {
    // 数据对齐不回退；见文件头注释。
  },
});

export default migration;
