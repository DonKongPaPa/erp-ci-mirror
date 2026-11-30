// @vitest-environment node
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import type { PermissionGrant } from '@nocobase/authorization/core';
import { expect, vi } from 'vitest';

import {
  upgradeR017InitiatorScope,
  type R017InitiatorScopeUpgradeServices,
} from '../../cli/authz/upgrade-r017-initiator-scope.js';
import { purchaseRequestPageGrant } from '../../database/main/seeds/202611280012_seed_purchase_request_page_grants.js';
import { staffPurchaseRequestGrant } from '../../database/main/seeds/202611280007_seed_purchase_request_grants.js';
import { readerShortageGrant, staffShortageGrant } from '../../database/main/seeds/202611280033_seed_material_shortage_grants.js';
import {
  grantPurchaseShortageConvert,
  purchaseShortageConvertGrant,
  revokeInitiatorGrants,
  staffPurchaseRequestViewGrant,
  staffShortageWritableGrant,
} from '../../database/main/seeds/202611300001_seed_initiator_scope_revocation.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

// 负载高时 30 秒不够；升级命令类测试按仓库惯例放宽。
vi.setConfig({ testTimeout: 120_000 });

/** 升级记录里字段顺序可能与声明不同，比较前先排序键。 */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => `${JSON.stringify(key)}:${canonical(nested)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
};
const has = (grants: readonly PermissionGrant[], candidate: PermissionGrant): boolean =>
  grants.some((grant) => canonical(grant) === canonical(candidate));

const isInitiatorTarget = (grant: PermissionGrant): boolean =>
  (grant.resource.type === 'composite' &&
    ['purchaseRequests', 'materialShortages'].includes(grant.resource.id)) ||
  (grant.resource.type === 'page' && grant.resource.id === 'purchaseRequests');

/** 真 Postgres 上的应用：新种子跑过之后 staff 已经是收窄形状。 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

test('升级命令把旧环境的 staff 发起授权撤掉，重跑不写，别的角色不动', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken);
  const before = new Map(
    (await authz.permissionSets.list()).map((set) => [set.key, set.revision]),
  );
  const staff = (await authz.permissionSets.get('staff'))!;
  const narrowed = staff.grants as unknown as PermissionGrant[];
  expect(has(narrowed, staffPurchaseRequestViewGrant)).toBe(true);
  expect(has(narrowed, staffPurchaseRequestGrant)).toBe(false);

  // 模拟尚未跑新种子的旧环境：把三条旧授权放回去。
  const restored = [
    ...narrowed.filter((grant) => !isInitiatorTarget(grant)),
    staffPurchaseRequestGrant,
    staffShortageGrant,
    purchaseRequestPageGrant,
  ];
  await authz.permissionSets.update(
    'staff', { key: 'staff', grants: restored as never }, staff.revision!,
  );
  // purchase 的旧环境没有 convert：撤掉刚补的那条，验升级命令只补这一条。
  const purchase = (await authz.permissionSets.get('purchase'))!;
  const purchaseGrants = purchase.grants as unknown as PermissionGrant[];
  expect(has(purchaseGrants, purchaseShortageConvertGrant)).toBe(true);
  const withoutConvert = purchaseGrants.filter(
    (grant) => !has([grant], purchaseShortageConvertGrant),
  );
  await authz.permissionSets.update(
    'purchase', { key: 'purchase', grants: withoutConvert as never }, purchase.revision!,
  );

  const changed = await upgradeR017InitiatorScope(
    { authorization: authz }, { info: () => {} },
  );
  expect(changed).toEqual({ changed: ['staff', 'purchase'], unchanged: [], missing: [], invalid: [] });
  const after = (await authz.permissionSets.get('staff'))!.grants as unknown as PermissionGrant[];
  expect(has(after, staffPurchaseRequestViewGrant)).toBe(true);
  expect(has(after, staffPurchaseRequestGrant)).toBe(false);
  expect(has(after, staffShortageWritableGrant)).toBe(true);
  expect(has(after, staffShortageGrant)).toBe(false);
  expect(has(after, purchaseRequestPageGrant)).toBe(false);
  // staff 的其它授权（含请假审批）与缺料写动作都在。
  for (const grant of narrowed.filter((entry) => !isInitiatorTarget(entry))) {
    expect(has(after, grant), 'staff 的其它授权不该被动').toBe(true);
  }

  const afterPurchase = (await authz.permissionSets.get('purchase'))!.grants as unknown as PermissionGrant[];
  expect(has(afterPurchase, purchaseShortageConvertGrant)).toBe(true);
  expect(has(afterPurchase, readerShortageGrant)).toBe(true);
  for (const grant of withoutConvert) {
    expect(has(afterPurchase, grant), 'purchase 的其它授权不该被动').toBe(true);
  }

  const revision = (await authz.permissionSets.get('staff'))!.revision;
  const purchaseRevision = (await authz.permissionSets.get('purchase'))!.revision;
  const again = await upgradeR017InitiatorScope(
    { authorization: authz }, { info: () => {} },
  );
  expect(again).toEqual({ changed: [], unchanged: ['staff', 'purchase'], missing: [], invalid: [] });
  expect((await authz.permissionSets.get('staff'))!.revision).toBe(revision);
  expect((await authz.permissionSets.get('purchase'))!.revision).toBe(purchaseRevision);
  for (const [key, value] of before) {
    if (key === 'staff' || key === 'purchase') continue;
    expect((await authz.permissionSets.get(key))!.revision, `${key} 不该被改动`).toBe(value);
  }
}, 30_000);

test('纯函数：收窄幂等，形状对不上的那一条整条跳过', () => {
  const extra: PermissionGrant = {
    resource: { type: 'composite', id: 'items' },
    actions: [{ action: 'view' }],
  };
  const first = revokeInitiatorGrants([
    staffPurchaseRequestGrant, staffShortageGrant, purchaseRequestPageGrant, extra,
  ]);
  expect(first.changed).toBe(true);
  expect(first.removed).toEqual([
    'purchaseRequests.write', 'materialShortages.convert', 'purchaseRequests.page.access',
  ]);
  expect(first.grants).toContainEqual(extra);
  expect(revokeInitiatorGrants(first.grants).changed).toBe(false);

  const tampered: PermissionGrant = {
    ...staffPurchaseRequestGrant,
    actions: staffPurchaseRequestGrant.actions.filter((action) => action.action !== 'void'),
  };
  const skipped = revokeInitiatorGrants([
    tampered, staffShortageGrant, purchaseRequestPageGrant,
  ]);
  expect(skipped.removed).not.toContain('purchaseRequests.write');
  expect(has(skipped.grants, tampered)).toBe(true);
  expect(skipped.removed).toEqual([
    'materialShortages.convert', 'purchaseRequests.page.access',
  ]);

  const added = grantPurchaseShortageConvert([readerShortageGrant]);
  expect(added.grants).toEqual([readerShortageGrant, purchaseShortageConvertGrant]);
  expect(grantPurchaseShortageConvert(added.grants).changed).toBe(false);
  // 只读基线被管理员改过时整条跳过，不追加。
  const tamperedReader: PermissionGrant = { ...readerShortageGrant, actions: [] };
  expect(grantPurchaseShortageConvert([tamperedReader]).changed).toBe(false);
  expect(grantPurchaseShortageConvert([extra, readerShortageGrant]).grants).toEqual([
    extra, readerShortageGrant, purchaseShortageConvertGrant,
  ]);
});

test('声明对不上时整条跳过，不写任何权限集', async () => {
  const update = vi.fn();
  const stub = {
    permissionSets: { list: vi.fn(async () => []), update },
    compositeResources: {
      getAction: (_id: string, action: string) => action !== 'submit',
      validateGrant: () => undefined,
    },
  } as unknown as R017InitiatorScopeUpgradeServices['authorization'];
  const report = await upgradeR017InitiatorScope(
    { authorization: stub }, { info: () => {} },
  );
  expect(report).toEqual({ changed: [], unchanged: [], missing: [], invalid: ['staff', 'purchase'] });
  expect(update).not.toHaveBeenCalled();
});
