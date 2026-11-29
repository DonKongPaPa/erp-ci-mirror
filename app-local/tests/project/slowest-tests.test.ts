import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 欠账 D-095 的量具：单测线越来越慢，判据产物里原先只有判定结果，没法按文件排序。
 * 这个脚本只读 vitest 的 JSON 报告、只打印；这里用一份造好的报告核对排序、按目录的合计，
 * 以及「它不是闸门」—— 报告读不到时以 0 退出。
 */

const repoRoot = path.resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '../../..',
);
const script = path.join(repoRoot, 'scripts', 'ci', 'slowest-tests.mjs');
const gate = readFileSync(
  path.join(repoRoot, 'scripts', 'ci', 'gate.sh'),
  'utf8',
);
const workflow = readFileSync(
  path.join(repoRoot, '.github', 'workflows', 'gate.yml'),
  'utf8',
);

function run(args: string[]) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

// 一条用例：[全名，耗时毫秒]；endTime 为 null 表示这份文件没跑完。
function file(
  name: string,
  start: number,
  end: number | null,
  cases: Array<[string, number]>,
) {
  return {
    name: `/runner/work/app-local/${name}`,
    status: 'passed',
    message: '',
    startTime: start,
    endTime: end,
    assertionResults: cases.map(([fullName, duration]) => ({
      fullName,
      title: fullName,
      status: 'passed',
      duration,
      failureMessages: [],
    })),
  };
}

function writeReport(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'hs-slowest-'));
  const report = path.join(dir, 'vitest.json');
  writeFileSync(
    report,
    JSON.stringify({
      success: true,
      testResults: [
        file('tests/server/b.test.ts', 0, 10_000, [['b 的用例', 9_000]]),
        file('tests/server/d.test.ts', 0, null, []),
        file('tests/client/c.test.tsx', 0, 20_000, [
          ['c 的一', 500],
          ['c 的二', 1_500],
        ]),
        file('tests/server/a.test.ts', 0, 30_000, [
          ['a 的一', 10_000],
          ['a 的二', 12_000],
          ['a 的三', 8_000],
        ]),
      ],
    }),
  );
  return report;
}

describe('slowest-tests.mjs', () => {
  it('按文件耗时从慢到快排，没跑完的文件不计入', () => {
    const out = run([writeReport(), '2']).stdout;
    const lines = out.split('\n');
    expect(lines[0]).toBe(
      '[slowest] 3 个文件，各文件耗时相加 60.0 秒（并行跑，大于墙钟时间）',
    );
    expect(lines[1]).toBe(
      '[slowest] 按目录：server 40.0 秒（2 个文件） | client 20.0 秒（1 个文件）',
    );
    expect(lines[2]).toBe('[slowest] 最慢的 2 份：');
    expect(lines.slice(3, 5)).toEqual([
      '  1. 30.0 秒  3 条  tests/server/a.test.ts',
      '  2. 20.0 秒  2 条  tests/client/c.test.tsx',
    ]);
    expect(out).not.toContain('d.test.ts');
  });

  it('最慢的用例也排出来，带上所在的文件', () => {
    const lines = run([writeReport(), '1', '3']).stdout.split('\n');
    // 只列 1 份文件：第 0 行合计、第 1 行按目录、第 2 行小标题、第 3 行那一份、第 4 行用例的小标题。
    expect(lines[4]).toBe('[slowest] 最慢的 3 条用例：');
    expect(lines.slice(5, 8)).toEqual([
      '  1. 12.0 秒  a 的二  (tests/server/a.test.ts)',
      '  2. 10.0 秒  a 的一  (tests/server/a.test.ts)',
      '  3. 9.0 秒  b 的用例  (tests/server/b.test.ts)',
    ]);
  });

  it('它不是闸门：报告读不到时以 0 退出并说明', () => {
    const result = run([
      path.join(tmpdir(), 'hs-slowest-不存在', 'vitest.json'),
    ]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('[slowest] 读不到报告');
  });

  it('不带报告路径时以 2 退出并给用法', () => {
    const result = run([]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('用法：slowest-tests.mjs <vitest.json>');
  });
});

describe('gate.sh 与工作流接上这份量具', () => {
  it('单测线只在 CI 的摘要开关打开时打逐文件耗时', () => {
    // 写判据的那一段：从紧凑摘要的开关起，到调用 verdict.mjs 止（这一段在 write_verdict 里）。
    const start = gate.indexOf('local -a summary_args=()');
    const block = gate.slice(
      start,
      gate.indexOf('node "$ROOT/scripts/ci/verdict.mjs"', start),
    );
    expect(block).toContain(
      'scripts/ci/slowest-tests.mjs" "$CI_DIR/vitest.json" 9>&- || true',
    );
    expect(
      block,
      '逐文件耗时要和紧凑摘要同一个开关：本地不开开关时输出逐字节不变',
    ).toMatch(
      /"\$\{GATE_UNIT_SUMMARY:-0\}" = "1" \] && \[ -f "\$CI_DIR\/vitest\.json" \]/u,
    );
  });

  it('单测线的判据产物带上 vitest 的 JSON 报告', () => {
    const start = workflow.indexOf('name: verdict-unit-');
    const block = workflow.slice(
      start,
      workflow.indexOf('if-no-files-found', start),
    );
    expect(block).toContain('.ci/vitest.json');
  });
});
