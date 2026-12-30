import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-003：处理质量工单的人能只读来源单据。
 *
 * `salesOrders`、`receivableRecons`、`salesReturns` 三个资源各加一个最窄的读动作
 * `qualitySourceView`，只给持 `fqc.ticket` 的两个角色：`quality_manager` 与
 * `quality_inspector`。别的角色一份不给；不开任何业务页面，也不给整张单据的查看权。
 * 新种子，不改已执行的 202611240001。
 *
 * 幂等只看本条授权在不在该角色上：角色带着别的授权也照常补，已有本条就跳过；
 * 缺角色不在这里建。已有环境走 `pnpm nocobase authz upgrade-r135-quality-source-view`。
 */
export const qualitySourceViewRoles = [
  'quality_manager',
  'quality_inspector',
] as const;

export const qualitySourceViewGrants: readonly PermissionGrant[] = [
  {
    resource: { type: 'composite', id: 'salesOrders' },
    actions: [{ action: 'qualitySourceView' }],
  },
  {
    resource: { type: 'composite', id: 'receivableRecons' },
    actions: [{ action: 'qualitySourceView' }],
  },
  {
    resource: { type: 'composite', id: 'salesReturns' },
    actions: [{ action: 'qualitySourceView' }],
  },
];

export const qualitySourceViewPermissionSets: readonly PermissionSet[] =
  qualitySourceViewRoles.map((role) =>
    definePermissionSet(role)
      .grant(qualitySourceViewGrants[0])
      .grant(qualitySourceViewGrants[1])
      .grant(qualitySourceViewGrants[2])
      .build());

export interface QualitySourceViewGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
}

const grantsText = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);
const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(grantsText(value)) as PermissionGrant[];

function hasGrant(
  stored: readonly PermissionGrant[],
  candidate: PermissionGrant,
): boolean {
  return stored.some(
    (entry) =>
      entry.resource.type === candidate.resource.type &&
      entry.resource.id === candidate.resource.id &&
      candidate.actions.every((wanted) =>
        entry.actions.some(
          (have) =>
            have.action === wanted.action &&
            JSON.stringify(have.policy) === JSON.stringify(wanted.policy),
        ),
      ),
  );
}

/** 已有环境：两个质量角色缺的 qualitySourceView 授权逐条补；不因为别的授权被改过就跳过。 */
export async function persistQualitySourceViewGrants(
  query: QueryAdapter,
): Promise<QualitySourceViewGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  for (const role of qualitySourceViewRoles) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', role)
      .executeTakeFirst();
    if (!row) {
      skipped.push(role);
      continue;
    }
    const stored = parseGrants(row.grants);
    const missing = qualitySourceViewGrants.filter(
      (candidate) => !hasGrant(stored, candidate),
    );
    if (missing.length === 0) {
      skipped.push(role);
      continue;
    }
    await query
      .updateTable('authorizationPermissionSets')
      .set({
        grants: JSON.stringify([...stored, ...missing]),
        updatedAt: new Date(),
      })
      .where('key', '=', role)
      .execute();
    granted.push(role);
  }
  return { granted, skipped };
}

export default defineSeed({
  name: '202612230002_seed_quality_source_view_grants',
  async run({ query }) {
    await persistQualitySourceViewGrants(query);
  },
});
