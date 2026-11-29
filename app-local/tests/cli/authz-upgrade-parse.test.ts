// @vitest-environment node
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { bindAppCommand, runAppCommand } from '@nocobase/app-testing/cli';
import { afterEach, describe, expect, it, vi } from 'vitest';

import AuthzUpgradeR002 from '../../cli/authz/upgrade-r002.js';
import AuthzUpgradeR003 from '../../cli/authz/upgrade-r003.js';
import AuthzUpgradeR026 from '../../cli/authz/upgrade-r026.js';

import { appRoot } from '../helpers/authz-transfer.js';

// 负载 22 以上 30 秒不够：2026-11-29 #371/#365 两次假红，升级命令类测试单独放宽。
vi.setConfig({ testTimeout: 120_000 });

/**
 * `authz upgrade-*` 跑完会在 stderr 打
 * `Command authz upgrade-r003 did not parse its arguments`（代码 UnparsedCommand）。
 * 根因在应用侧：export/import 的 run() 调了 this.parse(...)，三个升级命令没有，
 * oclif 的 Command._run() 收尾看到 parsed 为空就发这条告警。框架文件不能改，
 * 这里在命令侧补上 parse；告警用假应用服务跑真实命令验。
 */

const commands = [
  AuthzUpgradeR002,
  AuthzUpgradeR003,
  AuthzUpgradeR026,
] as const;

const restore: Array<() => void> = [];
afterEach(() => {
  for (const undo of restore.splice(0)) undo();
});

interface EmptyQuery {
  select(): EmptyQuery;
  where(): EmptyQuery;
  orderBy(): EmptyQuery;
  limit(): EmptyQuery;
  execute(): Promise<unknown[]>;
}

/**
 * 只满足升级命令的读取路径：三个目标角色都在，且三样加法都已经是 seed 的形状，
 * 没有可指派的人 —— 不写库、不缺角色、声明都对得上，所以命令以 0 退出。
 * 这一步的前提现在也是被断言的：加法没做成会非零退出，不能拿空权限集来验解析告警。
 */
function fakeApp() {
  const grants = [
    { resource: { type: 'page', id: 'knowledge' }, actions: [{ action: 'access' }] },
    { resource: { type: 'page', id: 'feedback' }, actions: [{ action: 'access' }] },
    {
      resource: { type: 'kb', id: 'kb.knowledge' },
      actions: [{ action: 'manage.related' }, { action: 'propose.related' }],
    },
    {
      resource: { type: 'composite', id: 'fqc' },
      actions: [
        { action: 'ticket' },
        { action: 'configure' },
        { action: 'submit' },
        { action: 'maintain' },
        {
          action: 'handle',
          policy: {
            type: 'composite',
            scopes: { fqcRoutingRules: 'allRecords', fqcScreeningReviews: 'allRecords' },
          },
        },
      ],
    },
  ];
  const sets = ['staff', 'quality_manager', 'quality_inspector'].map((key) => ({
    key,
    revision: 'r1',
    grants,
  }));
  const emptyQuery: EmptyQuery = {
    select: () => emptyQuery,
    where: () => emptyQuery,
    orderBy: () => emptyQuery,
    limit: () => emptyQuery,
    execute: async () => [],
  };
  const services = {
    permissionSets: {
      list: async () => sets,
      get: async (key: string) => sets.find((set) => set.key === key),
      listAssignments: async () => [],
    },
    pages: {
      grant: (id: string) => ({
        resource: { type: 'page', id },
        actions: [{ action: 'access' }],
      }),
    },
    compositeResources: {
      getAction: () => ({
        dataScopes: [
          { key: 'fqcTickets' },
          { key: 'fqcRoutingRules' },
          { key: 'fqcMessages' },
          { key: 'fqcScreenings' },
          { key: 'fqcScreeningReviews' },
        ],
      }),
      validateGrant: () => undefined,
    },
    connection: () => ({ query: { selectFrom: () => emptyQuery } }),
  };
  return {
    start: async () => undefined,
    shutdown: async () => undefined,
    container: { resolve: () => services },
  };
}

function run(command: (typeof commands)[number], argv: readonly string[]) {
  const Bound = bindAppCommand(command, {
    rootDir: appRoot,
    id: `authz:${command.name.replace('AuthzUpgrade', 'upgrade-').toLowerCase()}`,
    loadRuntime: async () => ({ scope: { destroy: async () => undefined } }),
    createApp: async () => fakeApp(),
  } as Parameters<typeof bindAppCommand>[1]);
  return runAppCommand(Bound, [...argv]);
}

describe('authz 升级命令的参数解析告警', () => {
  for (const [name, source, marker] of [
    ['upgrade-r002', 'upgrade-r002.ts', '[r002-review-scope] quality_manager before:'],
    ['upgrade-r003', 'upgrade-r003.ts', '[r003] === role grants ==='],
    ['upgrade-r026', 'upgrade-r026.ts', '[r026] === role grants ==='],
  ] as const) {
    it(`${name} 的 run() 调用 this.parse，不再触发 UnparsedCommand`, async () => {
      const command = commands.find(
        (entry) => entry.name.toLowerCase().endsWith(name.replace('-', '')),
      );
      expect(command, `${name} 命令类没找到`).toBeDefined();

      // 真实 oclif 收尾：parsed 为假才会 emitWarning，这里直接看它有没有发。
      const warn = vi
        .spyOn(process, 'emitWarning')
        .mockImplementation(() => undefined);
      restore.push(() => warn.mockRestore());
      const result = await run(command!, []);
      expect(result.error).toBeUndefined();
      expect(result.exitCode ?? 0).toBe(0);
      // 升级命令原有的输出行一个不少。
      expect(result.stdout).toContain(marker);
      const unparsed = warn.mock.calls.filter((args) =>
        (args as unknown[]).some(
          (arg) =>
            typeof arg === 'object' &&
            arg !== null &&
            'code' in arg &&
            (arg as { code?: unknown }).code === 'UnparsedCommand',
        ),
      );
      expect(unparsed, '命令跑完不该再发 UnparsedCommand 告警').toEqual([]);
      const text = readFileSync(
        path.join(appRoot, 'cli', 'authz', source),
        'utf8',
      );
      expect(text, `${name} 的 run() 必须先解析参数`).toMatch(
        /async run\(\)[^{]*\{\s*(?:\/\/[^\n]*\n\s*)*await this\.parse\(/u,
      );
    });
  }
});
