// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 「测试助手不再强杀数据库后端」验收第 1 条：测试目录里不许再出现结束 PostgreSQL
 * 后端的调用。在 PostgreSQL 16 上结束一个后端，postmaster 会按崩溃处理并重新初始化
 * 整个测试库实例，同机所有测试都会被踢掉。
 */
const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const TESTS_ROOT = path.join(REPO_ROOT, 'app-local', 'tests');
const FORBIDDEN = ['pg', 'terminate', 'backend'].join('_');
const TERMINATION_CALL = new RegExp(FORBIDDEN, 'iu');

function containsTerminationCall(source: string): boolean {
  return TERMINATION_CALL.test(source);
}

function walk(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const full = path.join(directory, entry);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

describe('测试目录不再结束 PostgreSQL 后端', () => {
  it('大小写不同的写法也认得出来', () => {
    const mixedCase = ['PG', 'Terminate', 'BACKEND'].join('_');
    expect(containsTerminationCall(`select ${mixedCase}(1)`)).toBe(true);
    expect(containsTerminationCall('select pg_backend_pid()')).toBe(false);
  });

  it('app-local/tests/** 里没有结束 PostgreSQL 后端的调用', () => {
    const files = walk(TESTS_ROOT).filter(
      (file) =>
        /\.(?:[cm]?[jt]sx?|json|sql|md|ya?ml)$/iu.test(file),
    );
    // 空扫描不算绿：路径写错或目录改名时也要红。
    expect(files).toContain(path.join(TESTS_ROOT, 'helpers', 'test-app.ts'));
    const offenders = files
      .filter((file) => containsTerminationCall(readFileSync(file, 'utf8')))
      .map((file) => path.relative(REPO_ROOT, file))
      .sort();
    expect(offenders, `测试目录里仍有结束数据库后端的调用：${offenders.join('、')}`).toEqual([]);
  });
});
