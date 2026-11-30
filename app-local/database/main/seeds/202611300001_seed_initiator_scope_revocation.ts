import type { PermissionGrant } from '@nocobase/authorization/core';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

import { staffPurchaseRequestGrant } from './202611280007_seed_purchase_request_grants.ts';
import { purchaseRequestPageGrant } from './202611280012_seed_purchase_request_page_grants.ts';
import { readerShortageGrant, staffShortageGrant } from './202611280033_seed_material_shortage_grants.ts';

/**
 * 发起范围收窄（用户 2026-11-30 裁决）：请购单的发起与「缺料转请购」只留给计划与采购，
 * 车间人员仍可记缺料、看缺料，由计划来提请购；请假不受影响。
 *
 * 已执行的 007 / 012 / 033 三颗种子不能改：本文件是新种子，全新安装时排在它们之后跑，
 * 已有环境 `pnpm nocobase db apply` 只跑这一颗；不跑种子的环境用
 * `pnpm nocobase authz upgrade-r017-initiator-scope` 对齐。
 *
 * 只收 staff 的三条：purchaseRequests 的写动作（保留 view 供看自己以前提的旧单）、
 * materialShortages.convert、purchaseRequests 页面 access；只给 purchase 补一条
 * materialShortages.convert（采购物料由计划与采购发起，计划早已有这条）。planning 与其它
 * 角色、staff 的缺料 create / view / update / void 与审批授权一行不动。
 *
 * 幂等只看本条授权在不在（撤销看旧形状、补授权看 convert 在不在）；声明对不上
 * （管理员改过那条的形状）整条跳过，不覆盖、不重排、不建角色、不补用户指派。
 */

/** 与 seed 007 的 staff 授权逐字一致，仅去掉写动作。 */
export const staffPurchaseRequestViewGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'purchaseRequests' },
  actions: staffPurchaseRequestGrant.actions.filter((action) => action.action === 'view'),
};

/** 与 seed 033 的 staff 授权逐字一致，仅去掉 convert。 */
export const staffShortageWritableGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'materialShortages' },
  actions: staffShortageGrant.actions.filter((action) => action.action !== 'convert'),
};

/** 键排序后比较：库里读回来的字段顺序与代码里声明的不必一致。 */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => `${JSON.stringify(key)}:${canonical(nested)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
};

const same = (left: unknown, right: unknown): boolean => canonical(left) === canonical(right);

export interface InitiatorScopeRevokeResult {
  readonly grants: PermissionGrant[];
  readonly changed: boolean;
  readonly removed: readonly string[];
}

/**
 * 纯函数：从 staff 的授权里撤掉发起范围。找不到声明的旧形状就整条跳过 —— 已经收窄过
 * （重跑）或被管理员改过都不会误伤；新增的其它授权也不受影响。
 */
export function revokeInitiatorGrants(
  stored: readonly PermissionGrant[],
): InitiatorScopeRevokeResult {
  const grants = [...stored];
  const removed: string[] = [];

  const purchaseIndex = grants.findIndex(
    (grant) => grant.resource.type === 'composite' && grant.resource.id === 'purchaseRequests',
  );
  if (purchaseIndex >= 0 && same(grants[purchaseIndex], staffPurchaseRequestGrant)) {
    grants[purchaseIndex] = staffPurchaseRequestViewGrant;
    removed.push('purchaseRequests.write');
  }

  const shortageIndex = grants.findIndex(
    (grant) => grant.resource.type === 'composite' && grant.resource.id === 'materialShortages',
  );
  if (shortageIndex >= 0 && same(grants[shortageIndex], staffShortageGrant)) {
    grants[shortageIndex] = staffShortageWritableGrant;
    removed.push('materialShortages.convert');
  }

  const pageIndex = grants.findIndex(
    (grant) => grant.resource.type === 'page' && grant.resource.id === 'purchaseRequests',
  );
  if (pageIndex >= 0 && same(grants[pageIndex], purchaseRequestPageGrant)) {
    grants.splice(pageIndex, 1);
    removed.push('purchaseRequests.page.access');
  }

  return { grants, changed: removed.length > 0, removed };
}

/** 与 seed 033 给 purchase 的只读授权并列的一条新授权：只有 convert，没有数据范围。 */
export const purchaseShortageConvertGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'materialShortages' },
  actions: [{ action: 'convert' }],
};

/** 补授权只看 convert 这一条在不在；只有只读基线原样在那才补，形状不对整条跳过。 */
export function grantPurchaseShortageConvert(
  stored: readonly PermissionGrant[],
): InitiatorScopeRevokeResult {
  const index = stored.findIndex(
    (grant) => grant.resource.type === 'composite' && grant.resource.id === 'materialShortages',
  );
  if (index < 0 || !same(stored[index], readerShortageGrant)) {
    return { grants: [...stored], changed: false, removed: [] };
  }
  if (stored.some((grant) => same(grant, purchaseShortageConvertGrant))) {
    return { grants: [...stored], changed: false, removed: [] };
  }
  return {
    grants: [...stored.slice(0, index + 1), purchaseShortageConvertGrant, ...stored.slice(index + 1)],
    changed: true,
    removed: ['purchase.materialShortages.convert'],
  };
}

export interface InitiatorScopeRevokeReport {
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}

const grantsText = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);
const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(grantsText(value)) as PermissionGrant[];

/** 已有环境：`db apply` 跑这一颗；角色不存在或本条授权已对都不写。 */
export const SCOPE_TARGETS = ['staff', 'purchase'] as const;

export async function persistInitiatorScopeRevocation(
  query: QueryAdapter,
): Promise<InitiatorScopeRevokeReport> {
  const changed: string[] = [];
  const unchanged: string[] = [];
  const missing: string[] = [];
  for (const key of SCOPE_TARGETS) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', key)
      .executeTakeFirst();
    if (!row) {
      missing.push(key);
      continue;
    }
    const stored = parseGrants(row.grants);
    const result = key === 'staff'
      ? revokeInitiatorGrants(stored)
      : grantPurchaseShortageConvert(stored);
    if (!result.changed) {
      unchanged.push(key);
      continue;
    }
    await query
      .updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify(result.grants), updatedAt: new Date() })
      .where('key', '=', key)
      .execute();
    changed.push(key);
  }
  return { changed, unchanged, missing, invalid: [] };
}

export default defineSeed({
  name: '202611300001_seed_initiator_scope_revocation',
  async run({ query }) {
    await persistInitiatorScopeRevocation(query);
  },
});
