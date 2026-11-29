import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-019 波 3 加片二：缺料授权的补授权种子。排在 032 之后，不改任何已执行种子。
 *
 * 四个现成角色：planning 五个动作、staff 同样五个但按建单人收窄、craft 与 purchase 只读。
 * 没有新角色、不补用户指派。幂等只看本条授权（资源、动作、范围）在不在，
 * 不比对整份授权 —— 管理员改过别的授权也照常补这条，已有的不覆盖、不重排。
 */
const NAMESPACE = 'app-local';
const RESOURCE = 'materialShortages';
/** 数据范围键是 storable 集合名；授权项的 composite scopes 必须用这个名字。 */
const SCOPE_COLLECTION = 'materialShortageQueries';
/** 与 server/material-shortage-record-access.ts 的键逐字一致。 */
export const MATERIAL_SHORTAGE_CREATOR_OWN = 'materialShortage.creatorOwn';
const WRITE_ACTIONS = ['create', 'update', 'convert', 'void'] as const;
const VIEW_ACTIONS = ['view'] as const;

const scoped = (
  action: string,
): { action: string; policy: { type: string; scopes: Record<string, string> } } => ({
  action,
  policy: {
    type: 'composite',
    scopes: { [SCOPE_COLLECTION]: MATERIAL_SHORTAGE_CREATOR_OWN },
  },
});

export const planningShortageGrant: PermissionGrant = {
  resource: { type: 'composite', id: RESOURCE },
  actions: [...VIEW_ACTIONS, ...WRITE_ACTIONS].map((action) => ({ action })),
};
export const staffShortageGrant: PermissionGrant = {
  resource: { type: 'composite', id: RESOURCE },
  actions: [...VIEW_ACTIONS, ...WRITE_ACTIONS].map((action) => scoped(action)),
};
export const readerShortageGrant: PermissionGrant = {
  resource: { type: 'composite', id: RESOURCE },
  actions: VIEW_ACTIONS.map((action) => ({ action })),
};

const set = (key: string, grant: PermissionGrant, title?: { key: string; ns: string }) =>
  definePermissionSet(key)
    .title(title ?? { key: `permissionSets.business.${key}`, ns: NAMESPACE })
    .grant(grant)
    .build();

export const materialShortagePermissionSets: readonly PermissionSet[] = [
  set('planning', planningShortageGrant),
  set('staff', staffShortageGrant),
  set('craft', readerShortageGrant, { key: 'permissionSets.business.craft', ns: NAMESPACE }),
  set('purchase', readerShortageGrant),
];

export interface ShortageGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
}

const grantsText = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);
const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(grantsText(value)) as PermissionGrant[];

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

/** 已有环境：缺的本条授权逐条补；整份授权被改过不影响判断。 */
export async function persistMaterialShortageGrants(
  query: QueryAdapter,
): Promise<ShortageGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  for (const permissionSet of materialShortagePermissionSets) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', permissionSet.key)
      .executeTakeFirst();
    // 四个都是现成角色；缺角色不在这里建，交给升级命令按声明处理。
    if (!row) {
      skipped.push(permissionSet.key);
      continue;
    }
    const stored = parseGrants(row.grants);
    const candidate = permissionSet.grants[0];
    if (candidate === undefined) {
      skipped.push(permissionSet.key);
      continue;
    }
    const missing = candidate.actions.filter(
      (action) => !hasAction(stored, candidate, action),
    );
    if (missing.length === 0) {
      skipped.push(permissionSet.key);
      continue;
    }
    await query
      .updateTable('authorizationPermissionSets')
      .set({
        grants: JSON.stringify([
          ...stored,
          { resource: candidate.resource, actions: missing },
        ]),
        updatedAt: new Date(),
      })
      .where('key', '=', permissionSet.key)
      .execute();
    granted.push(permissionSet.key);
  }
  return { granted, skipped };
}

export default defineSeed({
  name: '202611280033_seed_material_shortage_grants',
  async run({ query }) {
    await persistMaterialShortageGrants(query);
  },
});

