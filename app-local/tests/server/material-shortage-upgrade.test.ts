// @vitest-environment node
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import { expect } from 'vitest';

import {
  upgradeR019Shortage,
  type R019ShortageUpgradeServices,
} from '../../cli/authz/upgrade-r019-shortage.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-019 加片二 验收 12：`upgrade-r019-shortage` 给 planning / staff / craft / purchase
 * 补缺料动作；重跑不写、revision 不变、别的角色一行不动，声明对不上整条跳过。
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
  actions: readonly { action: string; policy?: { scopes?: Record<string, unknown> } }[];
}[];

const actionsOf = (grants: Grants): readonly string[] =>
  grants
    .filter(
      (grant) =>
        grant.resource.type === 'composite' &&
        grant.resource.id === 'materialShortages',
    )
    .flatMap((grant) => grant.actions.map((action) => action.action).sort());

const TARGETS = ['planning', 'staff', 'craft', 'purchase'] as const;

test('R-019 加片二 验收12: 新环境已含授权，升级命令重跑不写，revision 不变', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken);
  const before = new Map(
    (await authz.permissionSets.list()).map((set) => [set.key, set.revision]),
  );
  const report = await upgradeR019Shortage({ authorization: authz }, { info: () => {} });
  expect(report.targets).toEqual([...TARGETS]);
  expect(report.changed).toEqual([]);
  expect(report.unchanged).toEqual([...TARGETS]);
  expect(report.missing).toEqual([]);
  expect(report.invalid).toEqual([]);
  for (const [key, revision] of before) {
    expect((await authz.permissionSets.get(key))?.revision, `${key} 不该被改动`).toBe(revision);
  }
}, 30_000);

test('R-019 加片二 验收12: 旧环境缺授权逐条补齐，重跑不写；别的角色不动', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken);
  for (const key of TARGETS) {
    const set = (await authz.permissionSets.get(key))!;
    const trimmed = ((set.grants as unknown as Grants)).filter(
      (grant) => !(
        grant.resource.type === 'composite' &&
        grant.resource.id === 'materialShortages'
      ),
    );
    expect(trimmed.length).toBeLessThan((set.grants as unknown as Grants).length);
    await authz.permissionSets.update(key, { key, grants: trimmed as never }, set.revision!);
  }
  const others = new Map(
    (await authz.permissionSets.list())
      .filter((set) => !TARGETS.includes(set.key as typeof TARGETS[number]))
      .map((set) => [set.key, set.revision]),
  );

  const report = await upgradeR019Shortage({ authorization: authz }, { info: () => {} });
  expect(report.changed).toEqual([...TARGETS]);
  expect(report.created).toEqual([]);
  expect(actionsOf((await authz.permissionSets.get('planning'))!.grants as unknown as Grants))
    .toEqual(['convert', 'create', 'update', 'view', 'void']);
  // 发起范围收窄后，旧升级命令补回的 staff 授权也不含 convert。
  expect(actionsOf((await authz.permissionSets.get('staff'))!.grants as unknown as Grants))
    .toEqual(['create', 'update', 'view', 'void']);
  for (const key of ['craft', 'purchase'] as const) {
    expect(actionsOf((await authz.permissionSets.get(key))!.grants as unknown as Grants))
      .toEqual(['view']);
  }
  const revision = (await authz.permissionSets.get('planning'))!.revision;
  const again = await upgradeR019Shortage({ authorization: authz }, { info: () => {} });
  expect(again.changed).toEqual([]);
  expect((await authz.permissionSets.get('planning'))!.revision).toBe(revision);
  for (const [key, value] of others) {
    expect((await authz.permissionSets.get(key))?.revision, `${key} 不该被改动`).toBe(value);
  }
}, 30_000);

test('R-019 加片二 验收12: 声明对不上整条跳过，一个角色也不写', async () => {
  const readonly = {
    permissionSets: {
      list: async () => [{ key: 'planning', grants: [], revision: 'r1' }],
      get: async () => undefined,
      create: async () => { throw new Error('不该建角色'); },
      update: async () => { throw new Error('不该写授权'); },
    },
    compositeResources: {
      getAction: (_id: string, action: string) => action !== 'convert',
      validateGrant: () => undefined,
    },
  } as unknown as R019ShortageUpgradeServices['authorization'];
  const report = await upgradeR019Shortage(
    { authorization: readonly },
    { info: () => {} },
  );
  expect(report.invalid).toEqual([...TARGETS]);
  expect(report.changed).toEqual([]);
  expect(report.created).toEqual([]);
}, 30_000);
