import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-067 第一片「工艺文件」的授权种子：新文件，排在在途的 038 之后。
 *
 * 全新安装时随 db apply 跑；已有环境补授权走 `authz upgrade-r067-process-docs`。
 * 五个目标权限集都由更早的种子建出（craft 由 022，planning 由 003，
 * 质量两个由 001，production 由 031/R-023）——这里一行都不新建角色。
 *
 * 幂等只看「本条授权」（资源 + 动作 + 范围）在不在该角色上：在就跳过，
 * 不在就补，不比对整份授权；管理员改过的既有授权逐条原样留着。
 * root 由框架默认放行，不在种子里写。
 */
export const PROCESS_DOC_RESOURCE = 'processDocuments';
export const TARGET_ROLES = [
  'craft',
  'planning',
  'quality_manager',
  'quality_inspector',
  'production',
] as const;

/** 收件人解析读这四个权限集的指派；production 已由 R-023 建出，直接进通知名单。 */
export const RECIPIENT_ROLES = [
  'planning',
  'quality_manager',
  'quality_inspector',
  'production',
] as const;

export const ACTIONS_BY_ROLE: Readonly<Record<string, readonly string[]>> = {
  craft: ['view', 'maintain', 'download'],
  planning: ['view', 'download'],
  quality_manager: ['view', 'download'],
  quality_inspector: ['view', 'download'],
  production: ['view', 'download'],
};

export const processDocGrant = (role: string): PermissionGrant => ({
  resource: { type: 'composite', id: PROCESS_DOC_RESOURCE },
  actions: (ACTIONS_BY_ROLE[role] ?? []).map((action) => ({ action })),
});

export const processDocumentPermissionSets: readonly PermissionSet[] =
  TARGET_ROLES.map((role) =>
    definePermissionSet(role).grant(processDocGrant(role)).build(),
  );

export interface ProcessDocGrantReport {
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

/** 一条授权已在角色上：资源、动作、范围都要对上，不带范围的宽授权要用同一形状匹配。 */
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

/** 对五个现成角色只补缺的本片动作；缺角色跳过，不替别的种子建整份权限集。 */
export async function persistProcessDocumentGrants(
  query: QueryAdapter,
): Promise<ProcessDocGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  const missing: string[] = [];

  for (const set of processDocumentPermissionSets) {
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
    const addition: PermissionGrant = {
      resource: candidate.resource,
      actions: additions,
    };
    await query
      .updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify([...stored, addition]), updatedAt: new Date() })
      .where('key', '=', set.key)
      .execute();
    granted.push(set.key);
  }

  return { granted, skipped, missing };
}

export default defineSeed({
  name: '202611280039_seed_process_document_grants',
  async run({ query }) {
    await persistProcessDocumentGrants(query);
  },
});
