import type { PermissionGrant } from '@nocobase/authorization/core';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R-004：新页面 qualityAsk 的页面授权。已执行的种子不能回头改，所以另开一颗。
 *
 * 只给质量主管：质量员与部门主管不预置（取最窄范围，原则 13）。root 天然不受限，
 * 不写进任何权限集。已有环境执行 `pnpm nocobase db apply` 时只跑这一颗；管理员改过的
 * 角色不被覆盖，整份授权被改过也照常判断这一条在不在。已有环境若角色没勾这条，
 * 合并后由管理员在角色编辑器勾一次。
 */
export const qualityAskPageGrant: PermissionGrant = {
  resource: { type: 'page', id: 'qualityAsk' },
  actions: [{ action: 'access' }],
};

/** 只有质量主管预置；把新角色加进这张表就是显式放宽，要有理由。 */
export const QUALITY_ASK_PAGE_TARGETS = ['quality_manager'] as const;

export interface QualityAskPageGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
}

function grantsText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function parseGrants(value: unknown): PermissionGrant[] {
  return JSON.parse(grantsText(value)) as PermissionGrant[];
}

function hasGrant(stored: readonly PermissionGrant[]): boolean {
  return stored.some(
    (entry) =>
      entry.resource.type === qualityAskPageGrant.resource.type &&
      entry.resource.id === qualityAskPageGrant.resource.id &&
      qualityAskPageGrant.actions.every((action) =>
        entry.actions.some((have) => have.action === action.action),
      ),
  );
}

export async function persistQualityAskPageGrants(
  query: QueryAdapter,
): Promise<QualityAskPageGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  for (const key of QUALITY_ASK_PAGE_TARGETS) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', key)
      .executeTakeFirst();
    if (!row) {
      skipped.push(key);
      continue;
    }
    const stored = parseGrants(row.grants);
    if (hasGrant(stored)) {
      skipped.push(key);
      continue;
    }
    await query
      .updateTable('authorizationPermissionSets')
      .set({
        grants: JSON.stringify([...stored, qualityAskPageGrant]),
        updatedAt: new Date(),
      })
      .where('key', '=', key)
      .execute();
    granted.push(key);
  }
  return { granted, skipped };
}

export default defineSeed({
  name: '202611290001_seed_quality_ask_page',
  async run({ query }) {
    await persistQualityAskPageGrants(query);
  },
});
