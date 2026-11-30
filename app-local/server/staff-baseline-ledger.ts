import { isUniqueConstraintViolation, type DatabaseConnection } from '@nocobase/db';

/**
 * R011-01：staff 基线指派的账本。
 *
 * 框架撤掉角色指派是硬删除，光看 `authorizationPermissionSetAssignments` 分不清
 * 「管理员撤掉的」与「从来没有过的存量账号」。账本记「曾经指派过 staff」：
 * - 有 staff 指派：按已有处理，顺手补记账本（兼容账本上线前的存量账号）；
 * - 没有 staff 指派、账本里有：管理员撤销过，升级命令不再加回；
 * - 没有 staff 指派、账本里没有：真正的存量账号，升级命令补上并记账本。
 *
 * 只写这一张自建表；不碰框架的授权表，也不提供任何写端点。
 */
export const STAFF_BASELINE_LEDGER_TABLE = 'staffBaselineLedger';

/** 记账本：已存在就忽略（建人初始化器与升级命令可能同时写同一人）。 */
export async function recordStaffBaselineSeen(
  connection: DatabaseConnection,
  userId: string,
): Promise<void> {
  const now = new Date();
  try {
    await connection.query
      .insertInto(STAFF_BASELINE_LEDGER_TABLE)
      .values({ userId, createdAt: now, updatedAt: now })
      .execute();
  } catch (error) {
    // 建人初始化器与升级命令可能同时写同一人：已记过就算记过。
    if (!isUniqueConstraintViolation(error)) throw error;
  }
}

/** 升级命令按页读用户，先整批取账本键集，避免逐人查库。 */
export async function listStaffBaselineSeen(
  connection: DatabaseConnection,
): Promise<ReadonlySet<string>> {
  const rows = await connection.query
    .selectFrom(STAFF_BASELINE_LEDGER_TABLE)
    .select(['userId'])
    .execute();
  return new Set(rows.map((row) => String(row.userId)));
}
