import type { PermissionGrant } from '@nocobase/authorization/core';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

import {
  grantRevocationKey,
  listGrantRevocations,
} from '../../../server/grant-revocation-ledger.ts';

/**
 * 复刻补齐（客户经营与销售 第 3 条）：联系记录的业务授权与三个页面入口。
 *
 * 只给销售：`customerContactRecords` 的 view / create；页面授权 `customerContacts`、
 * `contactRecordReports`、`followUps`。不建角色、不动别的角色、不授用户名单端点。
 * root 天然全通，不写进权限集。
 *
 * 幂等：本条动作都已在授权里就不写；撤销账本里明确撤掉的动作不补回；
 * 管理员改过别的授权也不重排、不覆盖。
 *
 * 号段：011 已被质量经理种子、012 已被报表第二批种子占用，本片排 013。
 */
export const contactRecordGrants: readonly PermissionGrant[] = [
  {
    resource: { type: 'composite', id: 'customerContactRecords' },
    actions: [{ action: 'view' }, { action: 'create' }],
  },
  ...([
    'customerContacts',
    'contactRecordReports',
    'followUps',
  ] as const).map((id): PermissionGrant => ({
    resource: { type: 'page', id },
    actions: [{ action: 'access' }],
  })),
];

export const CONTACT_RECORD_TARGETS = ['sales'] as const;

export interface ContactRecordGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
}

const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(typeof value === 'string' ? value : JSON.stringify(value)) as PermissionGrant[];

/** 页面 access 必须不带条件；业务动作只比资源与动作名（默认无 policy）。 */
function hasGrant(stored: readonly PermissionGrant[], wanted: PermissionGrant): boolean {
  return stored.some(
    (entry) =>
      entry.resource.type === wanted.resource.type &&
      entry.resource.id === wanted.resource.id &&
      wanted.actions.every((action) =>
        entry.actions.some((have) => have.action === action.action && have.policy === undefined),
      ),
  );
}

export async function persistContactRecordGrants(
  query: QueryAdapter,
): Promise<ContactRecordGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  for (const key of CONTACT_RECORD_TARGETS) {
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
    const revoked = await listGrantRevocations(query);
    // 撤销账本里明确撤掉的单条动作不再补；其余缺的才写。
    const missing = contactRecordGrants
      .map((wanted) => ({
        resource: wanted.resource,
        actions: wanted.actions.filter(
          (action) => !revoked.has(grantRevocationKey(key, wanted.resource.id, action.action)),
        ),
      }))
      .filter((wanted) => wanted.actions.length > 0)
      .filter((wanted) => !hasGrant(stored, wanted));
    if (missing.length === 0) {
      skipped.push(key);
      continue;
    }
    await query
      .updateTable('authorizationPermissionSets')
      .set({
        grants: JSON.stringify([...stored, ...missing]),
        updatedAt: new Date(),
      })
      .where('key', '=', key)
      .execute();
    granted.push(key);
  }
  return { granted, skipped };
}

export default defineSeed({
  name: '202611300013_seed_contact_record_grants',
  async run({ query }) {
    await persistContactRecordGrants(query);
  },
});
