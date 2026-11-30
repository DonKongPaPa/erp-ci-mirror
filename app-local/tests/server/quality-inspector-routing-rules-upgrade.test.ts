// @vitest-environment node
import { authorizationToken } from '@nocobase/app-plugin-authorization';
import { expect } from 'vitest';

import {
  upgradeQualityInspectorRoutingRules,
  type QualityInspectorRoutingRulesServices,
} from '../../cli/authz/upgrade-r003-quality-inspector-routing-rules.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * 审计补片升级命令：新库已含本条授权，重跑不写、revision 不动；删掉后补齐；
 * 只动质量员这一条窄读，别的角色和已有的 fqc 授权一行不动。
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
const TARGET = 'quality_inspector';

const routingViewPolicies = (grants: Grants): readonly unknown[] =>
  grants
    .filter((grant) => grant.resource.type === 'composite' && grant.resource.id === 'fqc')
    .flatMap((grant) => grant.actions
      .filter((action) => action.action === 'view')
      .map((action) => action.policy));

test('新库已含 fqc.view(fqcRoutingRules)：升级命令重跑不写、revision 不变', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken);
  const before = new Map(
    (await authz.permissionSets.list()).map((set) => [set.key, set.revision]),
  );
  const report = await upgradeQualityInspectorRoutingRules({ authorization: authz }, { info: () => {} });
  expect(report.changed).toEqual([]);
  expect(report.unchanged).toEqual([TARGET]);
  expect(report.missing).toEqual([]);
  for (const [key, revision] of before) {
    expect((await authz.permissionSets.get(key))?.revision, `${key} 不该被改动`).toBe(revision);
  }
  const grants = (await authz.permissionSets.get(TARGET))!.grants as unknown as Grants;
  expect(routingViewPolicies(grants)).toContainEqual({
    type: 'composite',
    scopes: { fqcRoutingRules: 'allRecords' },
  });
}, 30_000);

test('旧环境被删掉的窄读补齐，重跑不写；别的角色一行不动', async ({ app }) => {
  const authz = app.container.resolve(authorizationToken);
  const set = (await authz.permissionSets.get(TARGET))!;
  const stored = set.grants as unknown as Grants;
  const trimmed = stored.filter((grant) => {
    if (grant.resource.type !== 'composite' || grant.resource.id !== 'fqc') return true;
    return !grant.actions.some((action) => {
      const policy = action.policy as { scopes?: Record<string, unknown> } | undefined;
      return action.action === 'view' &&
        policy?.scopes?.fqcRoutingRules === 'allRecords' &&
        Object.keys(policy.scopes).length === 1;
    });
  });
  expect(trimmed.length).toBeLessThan(stored.length);
  await authz.permissionSets.update(TARGET, { key: TARGET, grants: trimmed as never }, set.revision!);
  const others = new Map(
    (await authz.permissionSets.list())
      .filter((entry) => entry.key !== TARGET)
      .map((entry) => [entry.key, entry.revision]),
  );

  const report = await upgradeQualityInspectorRoutingRules({ authorization: authz }, { info: () => {} });
  expect(report.changed).toEqual([TARGET]);
  const revision = (await authz.permissionSets.get(TARGET))!.revision;
  const again = await upgradeQualityInspectorRoutingRules({ authorization: authz }, { info: () => {} });
  expect(again.changed).toEqual([]);
  expect((await authz.permissionSets.get(TARGET))!.revision).toBe(revision);
  for (const [key, value] of others) {
    expect((await authz.permissionSets.get(key))?.revision, `${key} 不该被改动`).toBe(value);
  }
}, 30_000);

test('声明对不上整条跳过；角色不存在记 missing，都不写', async () => {
  const calls: unknown[] = [];
  const fake: QualityInspectorRoutingRulesServices['authorization'] = {
    compositeResources: {
      getAction: () => undefined,
      validateGrant: () => undefined,
    },
    permissionSets: {
      list: async () => [{ key: TARGET, grants: [], revision: 'r1' }],
      update: async (...args: unknown[]) => { calls.push(args); },
    },
  } as never;
  const report = await upgradeQualityInspectorRoutingRules({ authorization: fake }, { info: () => {} });
  expect(report.changed).toEqual([]);
  expect(report.missing).toEqual([TARGET]);
  expect(calls).toEqual([]);
});
