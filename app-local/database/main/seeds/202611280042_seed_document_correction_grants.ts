import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-080 一期第二片「更正走流程」的授权种子，排在 040 之后。
 *
 * 全新安装随 db apply 跑；已有环境补授权走 `authz upgrade-r080-correction`。
 * 只给现成的业务角色补 action，不建角色、不指派用户、不覆盖管理员改过的授权。
 *
 * 幂等只看「本条授权」（资源 + 动作 + 范围）在不在那个角色上：在就跳过，不在就补。
 * `view` 带「仅本人提交的申请」范围键；`review` 只给 staff（与 approval.review 的种子
 * 角色一致），审批人与 root 看全部。root 由框架默认放行，不在种子里写。
 */
export const DOCUMENT_CORRECTION_RESOURCE = 'documentCorrections';
export const CREATOR_OWN_SCOPE = 'documentCorrections.creatorOwn';

export const TARGET_ROLES = [
  'staff', 'purchase', 'sales', 'warehouse', 'finance',
  'dept_manager', 'quality_manager', 'quality_inspector',
  'planning', 'production',
] as const;

/** 与 202611280002 的 approval.review 同口径：显式只给 staff。 */
export const REVIEW_ROLES = ['staff'] as const;

const viewAction: PermissionGrant['actions'][number] = {
  action: 'view',
  policy: {
    type: 'composite',
    scopes: { [DOCUMENT_CORRECTION_RESOURCE]: CREATOR_OWN_SCOPE },
  },
};

export function correctionGrant(role: string): PermissionGrant {
  const actions: PermissionGrant['actions'][number][] = [
    { action: 'request' },
    viewAction,
  ];
  if ((REVIEW_ROLES as readonly string[]).includes(role)) {
    actions.push({ action: 'review' });
  }
  return {
    resource: { type: 'composite', id: DOCUMENT_CORRECTION_RESOURCE },
    actions,
  };
}

export const documentCorrectionPermissionSets: readonly PermissionSet[] =
  TARGET_ROLES.map((role) =>
    definePermissionSet(role).grant(correctionGrant(role)).build(),
  );

export interface DocumentCorrectionGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
  readonly missing: readonly string[];
}

function grantsText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function parseGrants(value: unknown): PermissionGrant[] {
  return JSON.parse(grantsText(value)) as PermissionGrant[];
}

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

/** 逐条补缺，已有授权与管理员改过的都原样留着。 */
export async function persistDocumentCorrectionGrants(
  query: QueryAdapter,
): Promise<DocumentCorrectionGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  const missing: string[] = [];

  for (const set of documentCorrectionPermissionSets) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', set.key)
      .executeTakeFirst();
    if (!row) {
      missing.push(set.key);
      continue;
    }
    const stored = parseGrants(row.grants);
    const candidate = set.grants[0];
    if (candidate === undefined) {
      skipped.push(set.key);
      continue;
    }
    const additions = candidate.actions.filter(
      (action) => !hasAction(stored, candidate, action),
    );
    if (additions.length === 0) {
      skipped.push(set.key);
      continue;
    }
    await query
      .updateTable('authorizationPermissionSets')
      .set({
        grants: JSON.stringify([
          ...stored,
          { resource: candidate.resource, actions: additions },
        ]),
        updatedAt: new Date(),
      })
      .where('key', '=', set.key)
      .execute();
    granted.push(set.key);
  }

  return { granted, skipped, missing };
}

export default defineSeed({
  name: '202611280042_seed_document_correction_grants',
  async run({ query }) {
    await persistDocumentCorrectionGrants(query);
  },
});
