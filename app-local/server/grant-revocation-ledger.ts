import { isUniqueConstraintViolation } from '@nocobase/db';

/**
 * R017-07 撤回的撤销账本：角色 + 资源 + 动作一条记录。
 *
 * 选账本（同 #571 的 staff 基线账本）而不是 202611300001 的形状比对：形状比对只能让撤销种子
 * 自己不重复撤，挡不住 upgrade-r017-followup-grants 按「本条在不在」再加回来。
 * 账本只记明确撤掉的那一条；planning / dept_manager / purchase 与其它资源一行不动。
 */
export const GRANT_REVOCATION_LEDGER_TABLE = 'grantRevocationLedger';

export const grantRevocationKey = (
  role: string,
  resource: string,
  action: string,
): string => `${role}:${resource}:${action}`;

/** 种子拿到的是 QueryAdapter，命令拿到的是 connection.query；两者都满足这个最小形状。 */
export interface LedgerQuery {
  selectFrom(table: string): {
    select(fields: string[]): {
      execute(): Promise<readonly Record<string, unknown>[]>;
    };
  };
  insertInto(table: string): {
    values(value: Record<string, unknown>): { execute(): Promise<unknown> };
  };
}

export async function listGrantRevocations(
  query: LedgerQuery,
): Promise<ReadonlySet<string>> {
  const rows = await query
    .selectFrom(GRANT_REVOCATION_LEDGER_TABLE)
    .select(['key'])
    .execute();
  return new Set(rows.map((row) => String(row.key)));
}

/** 幂等：同一条撤销记过就算记过（种子与升级命令可能同时写）。 */
export async function markGrantRevoked(
  query: LedgerQuery,
  role: string,
  resource: string,
  action: string,
): Promise<void> {
  const key = grantRevocationKey(role, resource, action);
  try {
    await query
      .insertInto(GRANT_REVOCATION_LEDGER_TABLE)
      .values({ key, revokedAt: new Date() })
      .execute();
  } catch (error) {
    if (!isUniqueConstraintViolation(error)) throw error;
  }
}
