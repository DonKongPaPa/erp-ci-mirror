// @vitest-environment node
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { expect, test } from 'vitest';

import AuthzExport from '../../cli/authz/export.js';
import AuthzImport from '../../cli/authz/import.js';
import {
  authorization,
  createUser,
  openEnvironment,
  runCommand,
  temporaryDirectory,
  TEST_TIMEOUT,
} from '../helpers/authz-transfer.js';

/**
 * R028-02：数据范围进策略后，导出文件带范围字段；旧文件没有这个字段时按「全部」导入。
 *
 * 范围挂在 `bizOptions.view` 名下成员表的占位读授权上。导出写的是存储的授权
 * （`policy.scopes`），导入原样写回；旧文件的 `actions[0]` 没有 `policy`，
 * 展开复合动作时会落到声明里的 `.default(recordAccess.allRecords)`，即全部。
 */
test(
  'R028-02: a configured data scope survives export/import; an old file without it imports as all',
  { timeout: TEST_TIMEOUT },
  async () => {
    const directory = await temporaryDirectory();
    const source = await openEnvironment();
    const target = await openEnvironment();
    try {
      const username = 'r028scope';
      const sourceUserId = await createUser(source, username);
      const sourceAuthz = authorization(source);
      await sourceAuthz.permissionSets.create({
        key: 'r028-scoped',
        grants: [
          {
            resource: { type: 'composite', id: 'bizOptions' },
            actions: [
              {
                action: 'view',
                policy: {
                  type: 'composite',
                  scopes: { departmentMembers: 'org.myDepartments' },
                },
              },
            ],
          },
        ],
      });
      await sourceAuthz.permissionSets.assign({
        subject: { type: 'user', id: sourceUserId },
        permissionSet: 'r028-scoped',
      });

      const file = path.join(directory, 'scope.json');
      const exported = await runCommand(AuthzExport, source, 'authz:export', [
        '--out',
        file,
        '--json',
      ]);
      expect(exported.error).toBeUndefined();
      expect(exported.exitCode ?? 0).toBe(0);

      const document = JSON.parse(await readFile(file, 'utf8')) as {
        permissionSets: {
          key: string;
          grants: {
            resource: { type: string; id: string };
            actions: { action: string; policy?: { scopes?: Record<string, string> } }[];
          }[];
        }[];
      };
      const scopedSet = document.permissionSets.find(
        (set) => set.key === 'r028-scoped',
      );
      expect(scopedSet, '导出文件应包含这条权限集').toBeDefined();
      expect(
        scopedSet!.grants[0]!.actions[0]!.policy?.scopes,
        '导出文件要带范围字段',
      ).toEqual({ departmentMembers: 'org.myDepartments' });

      const targetUserId = await createUser(target, username);
      const imported = await runCommand(AuthzImport, target, 'authz:import', [
        '--file',
        file,
        '--json',
      ]);
      expect(imported.error).toBeUndefined();
      expect(imported.exitCode ?? 0).toBe(0);
      const restored = await authorization(target).permissionSets.get('r028-scoped');
      expect(restored?.grants).toEqual(scopedSet!.grants);

      // 模拟旧导出文件：复合动作上没有 policy，也就没有 scopes。
      const oldDocument = structuredClone(document);
      const oldSet = oldDocument.permissionSets.find(
        (set) => set.key === 'r028-scoped',
      )!;
      delete oldSet.grants[0]!.actions[0]!.policy;
      const oldFile = path.join(directory, 'old.json');
      await writeFile(oldFile, `${JSON.stringify(oldDocument, null, 2)}\n`, 'utf8');
      const importedOld = await runCommand(AuthzImport, target, 'authz:import', [
        '--file',
        oldFile,
        '--json',
      ]);
      expect(importedOld.error).toBeUndefined();
      expect(importedOld.exitCode ?? 0).toBe(0);

      const decision = await authorization(target)
        .for({ principal: { type: 'user', id: targetUserId } })
        .authorize({ resource: { type: 'composite', id: 'bizOptions' }, action: 'view' });
      expect(decision.effect).not.toBe('deny');
      const read = decision.conditions?.database?.['departmentMembers']?.read;
      // 没有选范围 → 声明里的默认 allRecords → 读范围是 true（不是解析不出的 false）。
      expect(
        read === true || (typeof read === 'object' && read !== null && read.scope === true),
        `旧文件按全部导入，实际读范围：${JSON.stringify(read)}`,
      ).toBe(true);
    } finally {
      await source.close();
      await target.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
