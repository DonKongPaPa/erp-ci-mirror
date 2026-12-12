import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';
import { randomUUID } from 'node:crypto';

/**
 * R-117：出货质量负责人（OQC 负责人）角色。已执行的种子不改，另起一颗。
 *
 * 这是质量反馈第一道分流的接收人：在 review 与 dispatch 之间用窄动作 `triage`
 * 确认类别/严重度并指定责任部门。授权收窄到两件事：
 * - 质量页 + `fqc.view`：能打开列表、读到初筛（view 动作声明覆盖五张表，范围必须给全）；
 * - `fqc.triage`：只读初筛、只改 reviewId/updatedAt，确认记录可建可读；不接触消息表的
 *   发件人姓名与联系方式，也不给 handle / intake / dispatch 的既有动作。
 *
 * root 直通，不写进任何权限集。角色不存在时新建；已存在时整颗跳过，不覆盖管理员改过的授权。
 */
const NAMESPACE = 'app-local';

const qualityPage: PermissionGrant = {
  resource: { type: 'page', id: 'quality' },
  actions: [{ action: 'access' }],
};

const viewScopes = {
  fqcMessages: 'allRecords',
  fqcScreenings: 'allRecords',
  fqcTickets: 'allRecords',
  fqcScreeningReviews: 'allRecords',
  fqcRoutingRules: 'allRecords',
} as const;

const triageScopes = {
  fqcScreenings: 'allRecords',
  fqcScreeningReviews: 'allRecords',
} as const;

const grantOf = (
  actions: readonly string[],
  scopes: Readonly<Record<string, string>>,
): PermissionGrant => ({
  resource: { type: 'composite', id: 'fqc' },
  actions: actions.map((action) => ({
    action,
    policy: { type: 'composite', scopes },
  })),
});

export const oqcManagerPermissionSets: readonly PermissionSet[] = [
  definePermissionSet('oqc_manager')
    .title({
      key: 'permissionSets.business.oqcManager',
      ns: NAMESPACE,
    })
    .grant(qualityPage)
    .grant(grantOf(['view'], viewScopes))
    .grant(grantOf(['triage'], triageScopes))
    .build(),
];

export interface OqcManagerSeedReport {
  readonly created: readonly string[];
  readonly skipped: readonly string[];
}

export async function ensureOqcManagerPermissionSet(
  query: QueryAdapter,
): Promise<OqcManagerSeedReport> {
  const created: string[] = [];
  const skipped: string[] = [];
  for (const set of oqcManagerPermissionSets) {
    const existing = await query
      .selectFrom('authorizationPermissionSets')
      .select('key')
      .where('key', '=', set.key)
      .executeTakeFirst();
    if (existing) {
      skipped.push(set.key);
      continue;
    }
    const now = new Date();
    await query
      .insertInto('authorizationPermissionSets')
      .values({
        id: randomUUID(),
        key: set.key,
        title: JSON.stringify(set.title),
        grants: JSON.stringify(set.grants),
        createdAt: now,
        updatedAt: now,
      })
      .execute();
    created.push(set.key);
  }
  return { created, skipped };
}

export default defineSeed({
  name: '202612040001_seed_oqc_manager',
  async run({ query }) {
    await ensureOqcManagerPermissionSet(query);
  },
});
