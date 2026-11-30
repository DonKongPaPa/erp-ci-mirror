// @vitest-environment node
import {
  authorizationToken,
  type AppAuthorization,
} from '@nocobase/app-plugin-authorization';
import type { DatabaseConnection } from '@nocobase/db';
import { expect } from 'vitest';

import {
  neededGrants,
  upgradeR080Correction,
  type R080CorrectionUpgradeServices,
} from '../../cli/authz/upgrade-r080-correction.js';
import {
  documentCorrectionPermissionSets,
  persistDocumentCorrectionGrants,
  TARGET_ROLES,
} from '../../database/main/seeds/202611280042_seed_document_correction_grants.js';
import { createAppTest } from '../helpers/test-app.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-080 一期第二片验收 9：升级命令给业务角色补 request / view（仅本人），
 * staff 另补 review；重跑不写、revision 不变。种子按本条授权判幂等。
 */
const test = createAppTest({
  scope: 'test',
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const services = (
  app: { container: { resolve(token: typeof authorizationToken): AppAuthorization } },
): R080CorrectionUpgradeServices => ({ authorization: app.container.resolve(authorizationToken) });

const RESOURCE = 'documentCorrections';

async function stripGrants(connection: DatabaseConnection, key: string): Promise<void> {
  const row = await connection.query
    .selectFrom('authorizationPermissionSets').select('grants')
    .where('key', '=', key).executeTakeFirstOrThrow();
  const stored = JSON.parse(String(row.grants)) as { resource: { id: string } }[];
  await connection.query.updateTable('authorizationPermissionSets')
    .set({
      grants: JSON.stringify(stored.filter((entry) => entry.resource.id !== RESOURCE)),
    })
    .where('key', '=', key).execute();
}

test('R-080: 042 种子给业务角色准备好动作，按本条授权判幂等', async ({ app, connection }) => {
  const authz = app.container.resolve(authorizationToken);
  expect(documentCorrectionPermissionSets.map((set) => set.key)).toEqual([...TARGET_ROLES]);
  for (const role of TARGET_ROLES) {
    const set = await authz.permissionSets.get(role);
    expect(set, `种子应当保留 ${role}`).toBeDefined();
    const actions = JSON.parse(JSON.stringify(set!.grants)) as {
      resource: { id: string }; actions: { action: string }[];
    }[];
    const found = actions.filter((entry) => entry.resource.id === RESOURCE);
    expect(found.length, `${role} 应有更正申请授权`).toBeGreaterThan(0);
    const names = found.flatMap((entry) => entry.actions.map((action) => action.action));
    expect(names).toContain('request');
    expect(names).toContain('view');
    if (role === 'staff') expect(names).toContain('review');
    else expect(names).not.toContain('review');
  }
  expect(neededGrants('unknown-role')).toEqual([]);

  expect(await persistDocumentCorrectionGrants(connection.query)).toEqual({
    granted: [], skipped: [...TARGET_ROLES], missing: [],
  });
  for (const role of TARGET_ROLES) await stripGrants(connection, role);
  expect(await persistDocumentCorrectionGrants(connection.query)).toEqual({
    granted: [...TARGET_ROLES], skipped: [], missing: [],
  });
  expect(await persistDocumentCorrectionGrants(connection.query)).toEqual({
    granted: [], skipped: [...TARGET_ROLES], missing: [],
  });
});

test('R-080: 升级命令补动作；重跑不写、revision 不变', async ({ app, connection }) => {
  const authz = app.container.resolve(authorizationToken);
  for (const role of TARGET_ROLES) await stripGrants(connection, role);
  const before = (await authz.permissionSets.get('staff'))?.revision;

  const report = await upgradeR080Correction(services(app), { info: () => {} });
  expect(report.changed.sort()).toEqual([...TARGET_ROLES].sort());
  expect(report.unchanged).toEqual([]);
  expect(report.missing).toEqual([]);
  expect(report.invalid).toEqual([]);
  expect((await authz.permissionSets.get('staff'))?.revision).not.toBe(before);

  const revision = (await authz.permissionSets.get('staff'))?.revision;
  const again = await upgradeR080Correction(services(app), { info: () => {} });
  expect(again.unchanged.sort()).toEqual([...TARGET_ROLES].sort());
  expect(again.changed).toEqual([]);
  expect((await authz.permissionSets.get('staff'))?.revision).toBe(revision);
});
