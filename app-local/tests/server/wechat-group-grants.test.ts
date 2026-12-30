// @vitest-environment node
import {
  authorizationToken,
  type AppAuthorization,
} from '@nocobase/app-plugin-authorization';
import type { QueryAdapter } from '@nocobase/db';
import { expect, vi } from 'vitest';

import AuthzUpgradeR137WechatGroups, {
  upgradeR137WechatGroups,
  type R137WechatGroupsUpgradeServices,
} from '../../cli/authz/upgrade-r137-wechat-groups.js';
import wechatGroupSeed, {
  WECHAT_GROUP_ROLES,
  WECHAT_SETTINGS_PAGE_ID,
  persistWechatGroupGrants,
  wechatGroupGrantsFor,
  wechatGroupPermissionSets,
  wechatGroupManageRoles,
  wechatGroupViewRoles,
  wechatSettingsPageGrant,
} from '../../database/main/seeds/202612230005_seed_wechat_group_grants.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { createAppTest } from '../helpers/test-app.js';

/**
 * R-001 S1：两个资源与授权。
 *
 * 对应表增改只给质量主管与 root；查与变更记录给质量主管、root、质量员；
 * 不授予任何业务角色「用户 · 读」，销售 / 仓管等无关角色一份没有。
 * 种子幂等只看本条授权；升级命令只补缺的、重跑不写、别的角色不动。
 */
vi.setConfig({ testTimeout: 120_000 });

const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

interface StoredGrant {
  resource: { type: string; id: string };
  actions: { action: string; policy?: unknown }[];
}
const parseGrants = (value: unknown): StoredGrant[] =>
  JSON.parse(
    typeof value === 'string' ? value : JSON.stringify(value),
  ) as StoredGrant[];
const actionsOf = (grants: readonly StoredGrant[], id: string): string[] =>
  grants
    .filter(
      (grant) =>
        grant.resource.type === 'composite' && grant.resource.id === id,
    )
    .flatMap((grant) => grant.actions.map((action) => action.action))
    .sort();
const hasPage = (grants: readonly StoredGrant[]): boolean =>
  grants.some(
    (grant) =>
      grant.resource.type === 'page' &&
      grant.resource.id === WECHAT_SETTINGS_PAGE_ID &&
      grant.actions.some((action) => action.action === 'access'),
  );
const services = (app: {
  container: { resolve(token: typeof authorizationToken): AppAuthorization };
}): R137WechatGroupsUpgradeServices => ({
  authorization: app.container.resolve(authorizationToken),
});

const OTHER_ROLES = [
  'sales',
  'warehouse',
  'purchase',
  'finance',
  'dept_manager',
  'staff',
  'planning',
  'craft',
  'production',
  'afterSales',
  'dept_manager',
] as const;

test('新资源与动作已登记；种子只给质量主管 / 质量员 / root，且没有用户·读', async ({
  app,
}) => {
  expect(wechatGroupSeed.name).toBe('202612230005_seed_wechat_group_grants');
  expect(WECHAT_GROUP_ROLES).toEqual([
    'quality_manager',
    'quality_inspector',
    'root',
  ]);
  expect(wechatGroupViewRoles).toEqual([
    'quality_manager',
    'quality_inspector',
    'root',
  ]);
  expect(wechatGroupManageRoles).toEqual(['quality_manager', 'root']);
  expect(wechatSettingsPageGrant).toEqual({
    resource: { type: 'page', id: WECHAT_SETTINGS_PAGE_ID },
    actions: [{ action: 'access' }],
  });
  expect(wechatGroupPermissionSets.map((set) => set.key)).toEqual([
    'quality_manager',
    'quality_inspector',
    'root',
  ]);
  // 仅这三类资源/动作；没有任何 users 资源授权。
  for (const role of WECHAT_GROUP_ROLES) {
    const grants = wechatGroupGrantsFor(role);
    expect(
      grants.map((grant) => grant.resource),
      `${role} 的授权只能落在两个新资源与新页面`,
    ).toEqual([
      { type: 'composite', id: 'fqcWechatGroups' },
      { type: 'composite', id: 'fqcWechatGroupChanges' },
      { type: 'page', id: 'wechatSettings' },
    ]);
    expect(
      grants.some(
        (grant) =>
          grant.resource.id === 'users' || grant.resource.type === 'users',
      ),
      `${role} 不该拿到用户·读`,
    ).toBe(false);
  }
  expect(
    actionsOf(
      [
        {
          resource: { type: 'composite', id: 'fqcWechatGroups' },
          actions: wechatGroupGrantsFor('quality_manager')[0].actions,
        },
      ],
      'fqcWechatGroups',
    ),
  ).toEqual(['manage', 'view']);
  expect(
    actionsOf(
      [
        {
          resource: { type: 'composite', id: 'fqcWechatGroups' },
          actions: wechatGroupGrantsFor('quality_inspector')[0].actions,
        },
      ],
      'fqcWechatGroups',
    ),
  ).toEqual(['view']);

  const authz = app.container.resolve(authorizationToken);
  expect(
    authz.compositeResources.getAction('fqcWechatGroups', 'view'),
  ).toBeDefined();
  expect(
    authz.compositeResources.getAction('fqcWechatGroups', 'manage'),
  ).toBeDefined();
  expect(
    authz.compositeResources.getAction('fqcWechatGroupChanges', 'view'),
  ).toBeDefined();
  const sets = await authz.permissionSets.list();
  const storedGrants = (role: string) =>
    parseGrants(sets.find((set) => set.key === role)?.grants ?? []);
  for (const role of WECHAT_GROUP_ROLES) {
    const grants = storedGrants(role);
    expect(
      actionsOf(grants, 'fqcWechatGroups'),
      `${role} 应能看对应表`,
    ).toContain('view');
    expect(
      actionsOf(grants, 'fqcWechatGroupChanges'),
      `${role} 应能看变更记录`,
    ).toContain('view');
    expect(hasPage(grants), `${role} 应有微信接入设置页`).toBe(true);
    if (role === 'quality_inspector') {
      expect(
        actionsOf(grants, 'fqcWechatGroups'),
        '质量员不能增改',
      ).not.toContain('manage');
    } else {
      expect(
        actionsOf(grants, 'fqcWechatGroups'),
        `${role} 应能增改`,
      ).toContain('manage');
    }
  }
  for (const role of OTHER_ROLES) {
    const grants = storedGrants(role);
    expect(
      actionsOf(grants, 'fqcWechatGroups'),
      `${role} 不该拿到对应表授权`,
    ).toEqual([]);
    expect(
      actionsOf(grants, 'fqcWechatGroupChanges'),
      `${role} 不该拿到变更记录授权`,
    ).toEqual([]);
    expect(hasPage(grants), `${role} 不该拿到设置页`).toBe(false);
  }
});

test('种子幂等只看本条授权：别的授权保留、只补缺的，重跑不写，缺角色不建', async () => {
  const stored = new Map<string, string>();
  const writes: { key: string; grants: string }[] = [];
  const query = {
    selectFrom: () => ({
      select: () => ({
        where: (_column: string, _op: string, key: string) => ({
          executeTakeFirst: async () => {
            const value = stored.get(key);
            return value === undefined ? undefined : { key, grants: value };
          },
        }),
      }),
    }),
    updateTable: () => ({
      set: (value: { grants: string }) => ({
        where: (_column: string, _op: string, key: string) => ({
          execute: async () => {
            writes.push({ key, grants: value.grants });
            stored.set(key, value.grants);
          },
        }),
      }),
    }),
  } as unknown as QueryAdapter;

  const otherGrant: StoredGrant = {
    resource: { type: 'composite', id: 'fqc' },
    actions: [{ action: 'view' }],
  };
  const partialView: StoredGrant = {
    resource: { type: 'composite', id: 'fqcWechatGroups' },
    actions: [{ action: 'view' }],
  };
  // quality_manager 已有别的授权与对应表 view，但缺 manage、变更记录与页面；
  // quality_inspector 已有别的授权；root 缺角色。
  stored.set('quality_manager', JSON.stringify([otherGrant, partialView]));
  stored.set('quality_inspector', JSON.stringify([otherGrant]));

  expect(await persistWechatGroupGrants(query)).toEqual({
    granted: ['quality_manager', 'quality_inspector'],
    skipped: ['root'],
  });
  expect(writes.map((write) => write.key)).toEqual([
    'quality_manager',
    'quality_inspector',
  ]);
  const manager = JSON.parse(
    stored.get('quality_manager') ?? '[]',
  ) as StoredGrant[];
  expect(manager.slice(0, 2)).toEqual([otherGrant, partialView]);
  expect(actionsOf(manager, 'fqcWechatGroups')).toEqual(['manage', 'view']);
  expect(actionsOf(manager, 'fqcWechatGroupChanges')).toEqual(['view']);
  expect(hasPage(manager)).toBe(true);
  const inspector = JSON.parse(
    stored.get('quality_inspector') ?? '[]',
  ) as StoredGrant[];
  expect(inspector[0]).toEqual(otherGrant);
  expect(actionsOf(inspector, 'fqcWechatGroups')).toEqual(['view']);
  expect(actionsOf(inspector, 'fqcWechatGroups')).not.toContain('manage');
  expect(hasPage(inspector)).toBe(true);

  expect(await persistWechatGroupGrants(query)).toEqual({
    granted: [],
    skipped: ['quality_manager', 'quality_inspector', 'root'],
  });
  expect(writes, '重跑不写').toHaveLength(2);

  const absent = {
    selectFrom: () => ({
      select: () => ({
        where: () => ({ executeTakeFirst: async () => undefined }),
      }),
    }),
    updateTable: () => {
      throw new Error('不建新角色');
    },
  } as unknown as QueryAdapter;
  expect(await persistWechatGroupGrants(absent)).toEqual({
    granted: [],
    skipped: ['quality_manager', 'quality_inspector', 'root'],
  });
});

test('升级命令只补质量主管 / 质量员 / root 的缺项，别的角色不动，重跑不写', async ({
  app,
  connection,
}) => {
  const authz = app.container.resolve(authorizationToken);
  const before = new Map<string, string>();
  for (const role of [...OTHER_ROLES, ...WECHAT_GROUP_ROLES]) {
    const set = await authz.permissionSets.get(role);
    if (set) before.set(role, JSON.stringify(set.grants));
  }
  const strip = async (role: string): Promise<void> => {
    const current = await authz.permissionSets.get(role);
    if (!current) return;
    const remaining = parseGrants(current.grants)
      .filter(
        (grant) =>
          !(
            grant.resource.type === 'composite' &&
            (grant.resource.id === 'fqcWechatGroups' ||
              grant.resource.id === 'fqcWechatGroupChanges')
          ) &&
          !(
            grant.resource.type === 'page' &&
            grant.resource.id === WECHAT_SETTINGS_PAGE_ID
          ),
      )
      .map((grant) => ({
        ...grant,
        actions: grant.actions.filter(
          (action) =>
            !(
              (grant.resource.id === 'fqcWechatGroups' &&
                (action.action === 'view' || action.action === 'manage')) ||
              (grant.resource.id === 'fqcWechatGroupChanges' &&
                action.action === 'view')
            ),
        ),
      }))
      .filter((grant) => grant.actions.length > 0);
    await connection.query
      .updateTable('authorizationPermissionSets')
      .set({ grants: JSON.stringify(remaining) })
      .where('key', '=', role)
      .execute();
  };
  for (const role of WECHAT_GROUP_ROLES) await strip(role);

  const stripped = new Map<string, string>();
  for (const role of OTHER_ROLES) {
    const set = await authz.permissionSets.get(role);
    if (set) stripped.set(role, JSON.stringify(set.grants));
  }

  const report = await upgradeR137WechatGroups(services(app), {
    info: () => undefined,
  });
  expect(report).toEqual({
    targets: [...WECHAT_GROUP_ROLES],
    changed: [...WECHAT_GROUP_ROLES],
    unchanged: [],
    missing: [],
    invalid: [],
  });

  for (const role of WECHAT_GROUP_ROLES) {
    const set = await authz.permissionSets.get(role);
    const grants = parseGrants(set?.grants ?? []);
    expect(actionsOf(grants, 'fqcWechatGroups'), `${role} 恢复 view`).toContain(
      'view',
    );
    expect(
      actionsOf(grants, 'fqcWechatGroupChanges'),
      `${role} 恢复变更记录 view`,
    ).toContain('view');
    expect(hasPage(grants), `${role} 恢复页面`).toBe(true);
    if (role === 'quality_inspector') {
      expect(
        actionsOf(grants, 'fqcWechatGroups'),
        '质量员仍不能增改',
      ).not.toContain('manage');
    } else {
      expect(
        actionsOf(grants, 'fqcWechatGroups'),
        `${role} 恢复 manage`,
      ).toContain('manage');
    }
  }
  for (const role of OTHER_ROLES) {
    const set = await authz.permissionSets.get(role);
    if (set) {
      expect(JSON.stringify(set.grants), `${role} 不该被动`).toBe(
        stripped.get(role),
      );
    }
  }

  const revisions = new Map<string, string | undefined>();
  for (const role of WECHAT_GROUP_ROLES) {
    revisions.set(role, (await authz.permissionSets.get(role))?.revision);
  }
  const second = await upgradeR137WechatGroups(services(app), {
    info: () => undefined,
  });
  expect(second.changed).toEqual([]);
  expect(second.unchanged).toEqual([...WECHAT_GROUP_ROLES]);
  for (const role of WECHAT_GROUP_ROLES) {
    expect((await authz.permissionSets.get(role))?.revision).toBe(
      revisions.get(role),
    );
  }
});

test('升级命令已登记在 authz 主题下', () => {
  expect(AuthzUpgradeR137WechatGroups.summary).toContain('R-001');
  expect(AuthzUpgradeR137WechatGroups.description).toContain('fqcWechatGroups');
  expect(AuthzUpgradeR137WechatGroups.description).toContain(
    'fqcWechatGroupChanges',
  );
  expect(AuthzUpgradeR137WechatGroups.description).toContain('wechatSettings');
});
