// @vitest-environment node
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import { databaseManagerToken } from '@nocobase/db';
import { expect } from 'vitest';

import {
  upgradeR067ProcessDocs,
  type R067ProcessDocsUpgradeServices,
} from '../../cli/authz/upgrade-r067-process-docs.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-067 第一片验收 8：新种子已含本片动作，升级命令重跑不写、revision 不变；
 * 删掉动作后补齐；声明对不上整条跳过；craft 原有的 BOM 授权与其它角色一行不动。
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

const TARGETS = ['craft', 'planning', 'quality_manager', 'quality_inspector', 'production'];

const docActions = (grants: Grants): readonly string[] =>
  grants
    .filter((grant) => grant.resource.type === 'composite' && grant.resource.id === 'processDocuments')
    .flatMap((grant) => grant.actions.map((action) => action.action).sort());

test('R-067 验收8：新种子已含动作，升级命令重跑不写、revision 不变', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken);
  const before = new Map(
    (await authz.permissionSets.list()).map((set) => [set.key, set.revision]),
  );
  const report = await upgradeR067ProcessDocs({ authorization: authz }, { info: () => {} });
  expect(report.targets).toEqual(TARGETS);
  expect(report.changed).toEqual([]);
  expect(report.unchanged).toEqual(TARGETS);
  expect(report.missing).toEqual([]);
  expect(report.invalid).toEqual([]);
  for (const [key, revision] of before) {
    expect((await authz.permissionSets.get(key))?.revision, `${key} 不该被改动`).toBe(revision);
  }
  expect(docActions((await authz.permissionSets.get('craft'))!.grants as unknown as Grants))
    .toEqual(['download', 'maintain', 'view']);
  for (const key of TARGETS.slice(1)) {
    expect(docActions((await authz.permissionSets.get(key))!.grants as unknown as Grants))
      .toEqual(['download', 'view']);
  }
}, 30_000);

test('R-067 验收8：旧环境被删掉的动作补齐，重跑不写；别的角色一行不动', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken);
  for (const key of TARGETS) {
    const set = (await authz.permissionSets.get(key))!;
    const trimmed = (set.grants as unknown as Grants)
      .filter((grant) => grant.resource.id !== 'processDocuments');
    expect(trimmed.length).toBeLessThan((set.grants as unknown as Grants).length);
    await authz.permissionSets.update(key, { key, grants: trimmed as never }, set.revision!);
  }
  const craft = (await authz.permissionSets.get('craft'))!.grants as unknown as Grants;
  const bomBefore = craft.filter(
    (grant) => grant.resource.type === 'composite' && grant.resource.id === 'boms',
  );
  // craft 另有 2026-12-21 小修片 B 的 boms.create；R-067 的升级命令不该动它。
  expect(bomBefore.flatMap((grant) => grant.actions.map((action) => action.action)).sort())
    .toEqual(['create', 'explode', 'view']);
  const others = new Map(
    (await authz.permissionSets.list())
      .filter((set) => !TARGETS.includes(set.key))
      .map((set) => [set.key, set.revision]),
  );

  const report = await upgradeR067ProcessDocs({ authorization: authz }, { info: () => {} });
  expect(report.changed).toEqual(TARGETS);
  const revision = (await authz.permissionSets.get('craft'))!.revision;
  const again = await upgradeR067ProcessDocs({ authorization: authz }, { info: () => {} });
  expect(again.changed).toEqual([]);
  expect((await authz.permissionSets.get('craft'))!.revision).toBe(revision);

  const craftAfter = (await authz.permissionSets.get('craft'))!.grants as unknown as Grants;
  expect(craftAfter.filter(
    (grant) => grant.resource.type === 'composite' && grant.resource.id === 'boms',
  )).toEqual(bomBefore);
  expect(docActions(craftAfter)).toEqual(['download', 'maintain', 'view']);
  for (const [key, value] of others) {
    expect((await authz.permissionSets.get(key))?.revision, `${key} 不该被改动`).toBe(value);
  }
}, 30_000);

test('R-067 验收8：声明对不上整条跳过，没有权限集时记 missing，都不写', async () => {
  const readonly = {
    permissionSets: {
      list: async () => [{ key: 'craft', grants: [], revision: 'r1' }],
      get: async () => undefined,
      create: async () => { throw new Error('不该建角色'); },
      update: async () => { throw new Error('不该写授权'); },
    },
    compositeResources: {
      getAction: (_id: string, action: string) => action !== 'download',
      validateGrant: () => undefined,
    },
  } as unknown as R067ProcessDocsUpgradeServices['authorization'];
  const report = await upgradeR067ProcessDocs(
    { authorization: readonly },
    { info: () => {} },
  );
  expect(report.invalid).toEqual(TARGETS);
  expect(report.changed).toEqual([]);
  expect(report.missing).toEqual([]);
}, 30_000);

test('R-067 验收8：缺某个角色时只记 missing，其它角色照常补齐', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken);
  await app.container.resolve(databaseManagerToken).connection().query
    .deleteFrom('authorizationPermissionSets')
    .where('key', '=', 'production')
    .execute();
  expect(await authz.permissionSets.get('production')).toBeUndefined();
  const report = await upgradeR067ProcessDocs({ authorization: authz }, { info: () => {} });
  expect(report.missing).toEqual(['production']);
  expect(report.changed).not.toContain('production');
  expect(report.unchanged).toContain('craft');
}, 30_000);
