// @vitest-environment node
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import { expect } from 'vitest';

import {
  upgradeProcessDocChangesItemView,
  type ProcessDocChangesItemViewServices,
} from '../../cli/authz/upgrade-r067-process-doc-changes-item-view.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * 审计补片升级命令：新库已含本条授权，重跑不写、revision 不动；删掉后补齐；
 * 声明对不上整条跳过；别的角色与别的资源一行不动。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

type Grants = readonly {
  resource: { type: string; id: string };
  actions: readonly { action: string; policy?: unknown }[];
}[];
// planning 已由 006 后续种子拿到 items.view，本片的升级命令不再管它。
const TARGETS = ['craft', 'quality_manager', 'quality_inspector'] as const;

const itemViewActions = (grants: Grants): readonly string[] =>
  grants
    .filter((grant) => grant.resource.type === 'composite' && grant.resource.id === 'items')
    .flatMap((grant) => grant.actions.map((action) => action.action))
    .sort();

test('新库已含 items.view：升级命令重跑不写、revision 不变', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken);
  const before = new Map(
    (await authz.permissionSets.list()).map((set) => [set.key, set.revision]),
  );
  const report = await upgradeProcessDocChangesItemView({ authorization: authz }, { info: () => {} });
  expect(report.changed).toEqual([]);
  expect(report.unchanged).toEqual([...TARGETS]);
  expect(report.missing).toEqual([]);
  for (const [key, revision] of before) {
    expect((await authz.permissionSets.get(key))?.revision, `${key} 不该被改动`).toBe(revision);
  }
  for (const role of TARGETS) {
    expect(itemViewActions((await authz.permissionSets.get(role))!.grants as unknown as Grants))
      .toEqual(role === 'craft' ? ['create', 'view'] : ['view']);
  }
}, 30_000);

test('旧环境被删掉的 items.view 补齐，重跑不写；别的角色一行不动', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken);
  for (const role of TARGETS) {
    const set = (await authz.permissionSets.get(role))!;
    const trimmed = (set.grants as unknown as Grants)
      .filter((grant) => !(grant.resource.type === 'composite' && grant.resource.id === 'items'));
    expect(trimmed.length).toBeLessThan((set.grants as unknown as Grants).length);
    await authz.permissionSets.update(role, { key: role, grants: trimmed as never }, set.revision!);
  }
  const craft = (await authz.permissionSets.get('craft'))!.grants as unknown as Grants;
  const bomBefore = craft.filter(
    (grant) => grant.resource.type === 'composite' && grant.resource.id === 'boms',
  );
  const others = new Map(
    (await authz.permissionSets.list())
      .filter((set) => !TARGETS.includes(set.key as never))
      .map((set) => [set.key, set.revision]),
  );

  const report = await upgradeProcessDocChangesItemView({ authorization: authz }, { info: () => {} });
  expect(report.changed).toEqual([...TARGETS]);
  const revision = (await authz.permissionSets.get('craft'))!.revision;
  const again = await upgradeProcessDocChangesItemView({ authorization: authz }, { info: () => {} });
  expect(again.changed).toEqual([]);
  expect((await authz.permissionSets.get('craft'))!.revision).toBe(revision);

  const craftAfter = (await authz.permissionSets.get('craft'))!.grants as unknown as Grants;
  expect(craftAfter.filter(
    (grant) => grant.resource.type === 'composite' && grant.resource.id === 'boms',
  )).toEqual(bomBefore);
  expect(itemViewActions(craftAfter)).toEqual(['view']);
  for (const [key, value] of others) {
    expect((await authz.permissionSets.get(key))?.revision, `${key} 不该被改动`).toBe(value);
  }
}, 30_000);

test('声明对不上整条跳过；角色不存在记 missing，都不写', async () => {
  const calls: unknown[] = [];
  const fake: ProcessDocChangesItemViewServices['authorization'] = {
    compositeResources: {
      getAction: () => undefined,
      validateGrant: () => undefined,
    },
    permissionSets: {
      list: async () => TARGETS.map((key) => ({ key, grants: [], revision: 'r1' })),
      update: async (...args: unknown[]) => { calls.push(args); },
    },
  } as never;
  const report = await upgradeProcessDocChangesItemView({ authorization: fake }, { info: () => {} });
  expect(report.changed).toEqual([]);
  expect(report.missing).toEqual([...TARGETS]);
  expect(calls).toEqual([]);
});
