import type { PermissionGrant } from '@nocobase/authorization/core';
import { definePermissionSet, type PermissionSet } from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-094 第一片：整单委外的授权新种子，排在 032 之后。全新安装时执行；已有环境
 * `db apply` 只跑这一颗。不回头改任何已执行的迁移与种子。
 *
 * view 给 planning / purchase / finance / warehouse / quality_inspector；
 * create / update / complete 只给 planning；void 只给 warehouse；feeView 只给 finance 与 root。
 * root 是管理员，不写权限集。不建角色、不补用户指派，只按「本条授权在不在」补动作：
 * 资源、动作、范围都对上才跳过，整份授权被改过不影响这些动作的判断。
 */
export const RESOURCE = 'outsourcingOrders';

/** 顺序即分配顺序；五个角色都由更早的种子建好。 */
export const OUTSOURCE_ROLES = [
  'planning', 'purchase', 'finance', 'warehouse', 'quality_inspector',
] as const;

export const OUTSOURCE_ACTIONS_BY_ROLE: Readonly<Record<string, readonly string[]>> = {
  planning: ['view', 'create', 'update', 'complete'],
  purchase: ['view'],
  finance: ['view', 'feeView'],
  warehouse: ['view', 'void'],
  quality_inspector: ['view'],
};

export const outsourcingGrant = (role: string): PermissionGrant => ({
  resource: { type: 'composite', id: RESOURCE },
  actions: (OUTSOURCE_ACTIONS_BY_ROLE[role] ?? []).map((action) => ({ action })),
});

export const outsourcingPermissionSets: readonly PermissionSet[] = OUTSOURCE_ROLES.map((role) =>
  definePermissionSet(role).grant(outsourcingGrant(role)).build());

export interface OutsourceGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
}

function grantsText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function parseGrants(value: unknown): PermissionGrant[] {
  return JSON.parse(grantsText(value)) as PermissionGrant[];
}

/** 一条授权已经在角色上：资源、动作、范围都要对上，不带范围的宽授权不算。 */
function hasAction(
  stored: readonly PermissionGrant[],
  candidate: PermissionGrant,
  action: PermissionGrant['actions'][number],
): boolean {
  return stored.some(
    (entry) =>
      entry.resource.type === candidate.resource.type &&
      entry.resource.id === candidate.resource.id &&
      entry.actions.some(
        (have) =>
          have.action === action.action &&
          JSON.stringify(have.policy) === JSON.stringify(action.policy),
      ),
  );
}

/** 已有环境：角色上缺的本片授权逐条补；整份授权被改过不影响这些动作的判断。 */
export async function persistOutsourcingGrants(
  query: QueryAdapter,
): Promise<OutsourceGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  for (const set of outsourcingPermissionSets) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', set.key)
      .executeTakeFirst();
    // 角色由更早的种子建：这里不替它们写整份权限集。
    if (!row) {
      skipped.push(set.key);
      continue;
    }
    const stored = parseGrants(row.grants);
    const candidate = set.grants[0];
    if (candidate === undefined) {
      skipped.push(set.key);
      continue;
    }
    const missing = candidate.actions.filter(
      (action) => !hasAction(stored, candidate, action),
    );
    if (missing.length === 0) {
      skipped.push(set.key);
      continue;
    }
    const addition: PermissionGrant = { resource: candidate.resource, actions: missing };
    await query
      .updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify([...stored, addition]), updatedAt: new Date() })
      .where('key', '=', set.key)
      .execute();
    granted.push(set.key);
  }
  return { granted, skipped };
}

export default defineSeed({
  name: '202611280035_seed_outsourcing_grants',
  async run({ query }) {
    await persistOutsourcingGrants(query);
  },
});
