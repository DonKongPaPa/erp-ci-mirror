// @vitest-environment node
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const repoRoot = path.resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '../../..',
);
const gate = readFileSync(
  path.join(repoRoot, 'scripts', 'ci', 'gate.sh'),
  'utf8',
);
const shardScript = path.join(repoRoot, 'scripts', 'ci', 'shard-unit-tests.mjs');

const temporary: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

afterEach(() => {
  for (const dir of temporary.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * R-156：unit 档分片。一次 vitest run 内部改不了 --maxWorkers，所以全量拆成串行多片，
 * 每片开跑前重新采样负载决定并行度。这里守两件事：
 *   1. 分片脚本不能漏文件、不能重复、不能拆开文件；
 *   2. gate.sh 用 vitest 自己的文件清单枚举、逐片串行跑、合并报告并把每片并行度交给 verdict.mjs。
 */
describe('gate.sh unit 档分片（R-156）', () => {
  function runShardScript(relativeFiles: readonly string[], shards: number) {
    const app = tempDir('r156-app-');
    const dir = tempDir('r156-shard-');
    const list = relativeFiles.map((relative) => {
      const absolute = path.join(app, relative);
      mkdirSync(path.dirname(absolute), { recursive: true });
      writeFileSync(absolute, `// ${relative}\n`);
      return { file: absolute, projectName: relative.includes('/client/') ? 'client' : 'node' };
    });
    const listFile = path.join(dir, 'unit-test-files.json');
    writeFileSync(listFile, `${JSON.stringify(list, null, 2)}\n`);
    const out = path.join(dir, 'plan.json');
    const result = spawnSync(
      process.execPath,
      [
        shardScript,
        '--list', listFile,
        '--shards', String(shards),
        '--app', app,
        '--out', out,
      ],
      { encoding: 'utf8' },
    );
    return { result, planFile: out, list, app, dir };
  }

  it('把 vitest list 的全量文件恰好分到各片：并集相等、不重不漏', () => {
    const files = [
      'tests/server/a.test.ts',
      'tests/server/deep/b.test.ts',
      'tests/server/c.test.tsx',
      'tests/client/a.test.ts',
      'tests/client/b.test.tsx',
      'tests/database/c.test.ts',
      'tests/cli/d.test.ts',
      'tests/project/e.test.ts',
      'tests/project/f.test.ts',
      'tests/server/g.test.ts',
      'tests/server/h.test.ts',
      'tests/client/i.test.tsx',
      'tests/database/j.test.ts',
    ];
    const { result, planFile } = runShardScript(files, 4);
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
    const plan = JSON.parse(readFileSync(planFile, 'utf8')) as {
      totalFiles: number;
      shardCount: number;
      shards: Array<{ index: number; fileCount: number; files: string[] }>;
    };
    expect(plan.totalFiles).toBe(files.length);
    expect(plan.shardCount).toBe(4);
    expect(plan.shards).toHaveLength(4);

    const collected: string[] = [];
    for (const shard of plan.shards) {
      expect(shard.fileCount).toBe(shard.files.length);
      expect(shard.files.length, '四片都不该是空的').toBeGreaterThan(0);
      expect(shard.files, '传给 vitest 的必须是相对 app-local 的路径').toEqual(
        [...shard.files].sort(),
      );
      expect(
        shard.files.every((file) => !path.isAbsolute(file) && file.startsWith('tests/')),
        `分片里出现非法路径：${shard.files.join(',')}`,
      ).toBe(true);
      collected.push(...shard.files);
    }
    expect([...collected].sort(), '分片并集必须等于分片前的全量文件').toEqual(
      [...files].sort(),
    );
    expect(new Set(collected).size, '同一个文件不能出现在两片里').toBe(files.length);
  });

  it('请求的片数多于文件数时只开实际有文件的分片，仍不漏文件', () => {
    const files = ['tests/server/only-a.test.ts', 'tests/client/only-b.test.tsx'];
    const { result, planFile } = runShardScript(files, 5);
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
    const plan = JSON.parse(readFileSync(planFile, 'utf8')) as {
      shards: Array<{ files: string[] }>;
    };
    expect(plan.shards).toHaveLength(2);
    expect(plan.shards.flatMap((shard) => shard.files).sort()).toEqual([...files].sort());
  });

  it('没有测试文件时不编造分片', () => {
    const { result, planFile } = runShardScript([], 4);
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
    const plan = JSON.parse(readFileSync(planFile, 'utf8')) as {
      totalFiles: number;
      shards: unknown[];
    };
    expect(plan.totalFiles).toBe(0);
    expect(plan.shards).toEqual([]);
  });

  function unitBlock(): string {
    const start = gate.indexOf('# >>> R-156 unit 分片块');
    expect(start, 'gate.sh 里找不到 R-156 unit 分片块起点。').toBeGreaterThan(-1);
    const end = gate.indexOf('# <<< R-156 unit 分片块 <<<', start);
    expect(end, 'gate.sh 里找不到 R-156 unit 分片块终点。').toBeGreaterThan(start);
    return gate.slice(start, end);
  }

  it('gate.sh 用 vitest 自己的全量文件清单、逐片串行重算并行度、合并报告', () => {
    const block = unitBlock();
    expect(block).toContain('pnpm exec vitest list --filesOnly --json');
    expect(block).toContain('shard-unit-tests.mjs');
    expect(block).toContain('--app "$APP"');

    const loopStart = block.indexOf('for shard_idx in');
    expect(loopStart, '分片必须在一个循环里逐片执行').toBeGreaterThan(-1);
    const loop = block.slice(loopStart);
    const resampleAt = loop.indexOf('compute_vitest_workers');
    const runAt = loop.indexOf('pnpm exec vitest run');
    expect(resampleAt, '每片开跑前必须重新采样 compute_vitest_workers').toBeGreaterThan(-1);
    expect(runAt, '循环里必须有 vitest run').toBeGreaterThan(resampleAt);
    expect(loop).toContain('"${shard_files[@]}"');
    expect(loop, '分片不能顺手做测试过滤').not.toContain('--changed');
    expect(loop, '分片不能按名字过滤用例').not.toContain('--testNamePattern');
    expect(loop, '分片不能额外排除文件').not.toContain('--exclude');
    expect(loop, '分片必须串行：不能让某一片进后台').not.toMatch(/&\s*$/mu);

    expect(block).toContain('merge-test-reports.mjs');
    expect(block).toContain('"$CI_DIR/vitest.json"');
    expect(block).toContain('unit-shards.json');

    const callerAt = gate.indexOf('run_unit_test_stage "$started"');
    expect(callerAt, 'unit/beta/all 的 test 阶段必须走分片函数').toBeGreaterThan(-1);
    expect(
      gate.includes('--vitest-shards'),
      'write_verdict 必须把逐片并行度交给 verdict.mjs。',
    ).toBe(true);
  });

  it('逐片调用真实分片脚本：每片重新取 worker 数、全覆盖文件、报告合并计数一致', () => {
    const files = [
      'tests/server/a.test.ts',
      'tests/server/b.test.ts',
      'tests/server/c.test.ts',
      'tests/client/d.test.tsx',
      'tests/client/e.test.tsx',
      'tests/database/f.test.ts',
      'tests/server/g.test.ts',
    ];
    const harness = runUnitStageHarness(files);
    expect(harness.result.status, `${harness.result.stdout}${harness.result.stderr}`).toBe(0);
    expect(harness.result.stdout).toContain('STAGE_OK');
    expect(harness.result.stdout).toContain('RESULT:--result');
    expect(harness.result.stdout).toContain('test=passed:');

    const calls = harness.calls;
    expect(calls).toHaveLength(3);
    expect(calls.map((call) => call.workers), '三片各自采样到的并行度').toEqual([8, 3, 2]);
    const collected = calls.flatMap((call) => call.files);
    expect([...collected].sort(), '逐片传给 vitest 的文件并集必须等于全量').toEqual(
      [...files].sort(),
    );
    expect(new Set(collected).size).toBe(files.length);

    const merged = JSON.parse(
      readFileSync(path.join(harness.ciDir, 'vitest.json'), 'utf8'),
    ) as { numTotalTests: number; numPassedTests: number; numFailedTests: number };
    expect(merged.numTotalTests, '合并后的 total 必须与分片前一致').toBe(files.length);
    expect(merged.numPassedTests).toBe(files.length);
    expect(merged.numFailedTests).toBe(0);

    const shards = JSON.parse(
      readFileSync(path.join(harness.ciDir, 'unit-shards.json'), 'utf8'),
    ) as Array<{
      index: number;
      total: number;
      files: number;
      load1: number;
      baseWorkers: number;
      loadCap: number | null;
      workers: number;
      clamped: boolean;
      reason: string;
    }>;
    expect(shards).toHaveLength(3);
    expect(shards[0]).toMatchObject({
      index: 1,
      total: 3,
      load1: 0,
      baseWorkers: 8,
      loadCap: 8,
      workers: 8,
      clamped: false,
    });
    expect(shards[1]).toMatchObject({
      index: 2,
      total: 3,
      load1: 9,
      baseWorkers: 8,
      loadCap: 3,
      workers: 3,
      clamped: true,
    });
    expect(shards[2]).toMatchObject({
      index: 3,
      load1: 13,
      baseWorkers: 8,
      loadCap: 2,
      workers: 2,
      clamped: true,
    });
    expect(shards.map((shard) => shard.files).reduce((a, b) => a + b, 0)).toBe(files.length);
    expect(shards[1].reason).toContain('按负载 9 收紧到 3');
  });

  it('某一片失败时仍跑完其余片，合并不漏计数并判失败', () => {
    const files = [
      'tests/server/a.test.ts',
      'tests/server/fail.test.ts',
      'tests/server/c.test.ts',
      'tests/client/d.test.tsx',
      'tests/client/e.test.tsx',
      'tests/database/f.test.ts',
      'tests/server/g.test.ts',
    ];
    const harness = runUnitStageHarness(files, 'tests/server/fail.test.ts');
    expect(harness.result.status, `${harness.result.stdout}${harness.result.stderr}`).toBe(0);
    expect(harness.result.stdout).toContain('STAGE_FAILED');
    expect(harness.result.stdout).toContain('test=failed:');

    expect(harness.calls).toHaveLength(3);
    const collected = harness.calls.flatMap((call) => call.files);
    expect([...collected].sort()).toEqual([...files].sort());

    const merged = JSON.parse(
      readFileSync(path.join(harness.ciDir, 'vitest.json'), 'utf8'),
    ) as { numTotalTests: number; numFailedTests: number; success: boolean };
    expect(merged.numTotalTests, '失败片也要并入，计数不能少').toBe(files.length);
    expect(merged.numFailedTests).toBeGreaterThan(0);
    expect(merged.success).toBe(false);
  });

  it('worker 算法同时产出每片要记的 load1、初始上限、负载上限与是否钳位', () => {
    expect(runWorkerFields({ cores: 16, load: 0 })).toBe('4|16|0|4|4|0');
    expect(runWorkerFields({ cores: 16, load: 5 })).toBe('4|16|5|4|4|0');
    expect(runWorkerFields({ cores: 16, load: 9 })).toBe('3|16|9|4|3|1');
    expect(runWorkerFields({ cores: 16, load: 13 })).toBe('2|16|13|4|2|1');
    expect(runWorkerFields({ cores: 16, load: 0, stage: 'fast' })).toBe('8|16|0|8|8|0');
    expect(runWorkerFields({ cores: 16, load: 0, stage: 'pr' })).toBe('4|16|0|4|4|0');
    expect(runWorkerFields({ cores: 16, load: 13, stage: 'pr' })).toBe('2|16|13|4|2|1');
    expect(runWorkerFields({ cores: 4, load: 30, ci: true })).toBe('4|4|30|4||0');
    expect(runWorkerFields({ cores: 16, load: 20, override: '6' })).toBe('6|16|20|6||0');
    expect(runWorkerFields({ cores: 16, load: 0, unitCap: '6' })).toBe('6|16|0|6|6|0');
  });

  it('verdict.mjs 把逐片并行度与收紧原因写进 runner.vitestShards', () => {
    const dir = tempDir('r156-verdict-');
    const shardsFile = path.join(dir, 'unit-shards.json');
    const shards = [
      {
        index: 1,
        total: 1,
        files: 2,
        load1: 9,
        baseWorkers: 8,
        loadCap: 3,
        workers: 3,
        clamped: true,
        reason: '本机留 4 核给桌面、至多 8；按负载 9 收紧到 3',
      },
    ];
    writeFileSync(shardsFile, `${JSON.stringify(shards, null, 2)}\n`);
    const out = path.join(dir, 'verdict.json');
    const result = spawnSync(
      process.execPath,
      [
        path.join(repoRoot, 'scripts', 'ci', 'verdict.mjs'),
        '--stage', 'unit',
        '--out', out,
        '--vitest-max-workers', '3',
        '--cores', '16',
        '--vitest-shards', shardsFile,
        '--result', 'lint=passed:1',
        '--result', 'typecheck=passed:1',
        '--result', 'component-check=passed:1',
        '--result', 'test=passed:1',
      ],
      { encoding: 'utf8', cwd: path.join(repoRoot, 'app-local') },
    );
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
    const verdict = JSON.parse(readFileSync(out, 'utf8')) as {
      runner: { vitestMaxWorkers: number; cores: number; vitestShards?: unknown };
    };
    expect(verdict.runner.vitestMaxWorkers).toBe(3);
    expect(verdict.runner.cores).toBe(16);
    expect(verdict.runner.vitestShards).toEqual(shards);
  });
});

type WorkerCase = {
  cores: number;
  load: number;
  stage?: string;
  ci?: boolean;
  override?: string;
  unitCap?: string;
};

function runWorkerFields(options: WorkerCase): string {
  const fakeBin = tempDir('r156-fakebin-');
  writeFileSync(path.join(fakeBin, 'nproc'), `#!/bin/sh\necho ${options.cores}\n`, { mode: 0o755 });
  writeFileSync(path.join(fakeBin, 'getconf'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const start = gate.indexOf('# vitest worker 上限（R-055');
  expect(start).toBeGreaterThan(-1);
  const end = gate.indexOf("printf '\\n\\033[36m[gate] vitest worker 上限", start);
  expect(end).toBeGreaterThan(start);
  const algorithm = gate.slice(start, end);
  const env = { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ''}` };
  delete env.CI;
  delete env.GITHUB_ACTIONS;
  delete env.VITEST_MAX_WORKERS;
  delete env.GATE_UNIT_WORKER_CAP;
  env.HS_GATE_LOAD_OVERRIDE = String(options.load);
  if (options.ci) env.CI = 'true';
  if (options.override !== undefined) env.VITEST_MAX_WORKERS = options.override;
  if (options.unitCap !== undefined) env.GATE_UNIT_WORKER_CAP = options.unitCap;
  const script = [
    'set -uo pipefail',
    'GATE_VITEST_WORKERS=""',
    'GATE_RUNNER_CORES=""',
    `STAGE=${shellQuote(options.stage ?? 'unit')}`,
    'fail() { printf "FAIL: %s\\n" "$1" >&2; exit 9; }',
    algorithm,
    'printf "%s|%s|%s|%s|%s|%s\\n" "${GATE_VITEST_WORKERS:-}" "${GATE_RUNNER_CORES:-}" "${GATE_LOAD1:-}" "${GATE_BASE_WORKERS:-}" "${GATE_LOAD_CAP:-}" "${GATE_WORKERS_CLAMPED:-}"',
  ].join('\n');
  const result = spawnSync('bash', ['-c', script], { encoding: 'utf8', env });
  expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
  return `${result.stdout}${result.stderr}`.trim();
}

type FakeCall = { workers: number; files: string[] };

function runUnitStageHarness(
  relativeFiles: readonly string[],
  failMarker?: string,
): {
  result: ReturnType<typeof spawnSync>;
  calls: FakeCall[];
  ciDir: string;
  appDir: string;
} {
  const appDir = tempDir('r156-harness-app-');
  const root = tempDir('r156-harness-root-');
  const ciDir = path.join(root, '.ci');
  const binDir = path.join(root, 'bin');
  const toolsDir = path.join(root, 'tools');
  mkdirSync(ciDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  mkdirSync(toolsDir, { recursive: true });

  const list = relativeFiles.map((relative) => {
    const absolute = path.join(appDir, relative);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, `// ${relative}\n`);
    return { file: absolute, projectName: relative.includes('/client/') ? 'client' : 'node' };
  });
  const listFile = path.join(root, 'vitest-list.json');
  writeFileSync(listFile, `${JSON.stringify(list, null, 2)}\n`);
  const logFile = path.join(root, 'pnpm-calls.jsonl');
  writeFileSync(logFile, '');

  const helper = path.join(toolsDir, 'fake-pnpm.mjs');
  writeFileSync(
    helper,
    `import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
if (args[0] === 'exec' && args[1] === 'vitest' && args[2] === 'list') {
  process.stdout.write(readFileSync(process.env.FAKE_LIST_FILE, 'utf8'));
  process.exit(0);
}
if (args[0] === 'exec' && args[1] === 'vitest' && args[2] === 'run') {
  const rest = args.slice(3);
  const maxArg = rest.find((arg) => arg.startsWith('--maxWorkers='));
  const workers = Number(maxArg?.slice('--maxWorkers='.length));
  const outArg = rest.find((arg) => arg.startsWith('--outputFile.json='));
  if (!outArg) process.exit(7);
  const out = outArg.slice('--outputFile.json='.length);
  const files = rest.filter((arg) => !arg.startsWith('--'));
  const failed = Boolean(process.env.FAKE_FAIL_MARKER) && files.includes(process.env.FAKE_FAIL_MARKER);
  appendFileSync(process.env.FAKE_LOG, JSON.stringify({ workers, files }) + '\\n');
  mkdirSync(path.dirname(out), { recursive: true });
  const report = {
    numTotalTestSuites: files.length,
    numPassedTestSuites: failed ? files.length - 1 : files.length,
    numFailedTestSuites: failed ? 1 : 0,
    numPendingTestSuites: 0,
    numTotalTests: files.length,
    numPassedTests: failed ? files.length - 1 : files.length,
    numFailedTests: failed ? 1 : 0,
    numPendingTests: 0,
    numTodoTests: 0,
    startTime: Date.now(),
    success: !failed,
    testResults: files.map((file, index) => ({
      name: path.join(process.env.FAKE_APP, file),
      status: failed && index === 0 ? 'failed' : 'passed',
      assertionResults: [{
        fullName: file,
        status: failed && index === 0 ? 'failed' : 'passed',
        failureMessages: [],
      }],
    })),
  };
  writeFileSync(out, JSON.stringify(report));
  process.exit(failed ? 1 : 0);
}
console.error('unexpected fake pnpm args:', args.join(' '));
process.exit(2);
`,
  );
  writeFileSync(
    path.join(binDir, 'pnpm'),
    `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(helper)} "$@"\n`,
    { mode: 0o755 },
  );
  writeFileSync(
    path.join(binDir, 'node'),
    `#!/bin/sh\nexec ${shellQuote(process.execPath)} "$@"\n`,
    { mode: 0o755 },
  );

  const block = (() => {
    const start = gate.indexOf('# >>> R-156 unit 分片块');
    const end = gate.indexOf('# <<< R-156 unit 分片块 <<<', start);
    expect(start).toBeGreaterThan(-1);
    expect(end, 'R-156 分片块的起止标记必须存在').toBeGreaterThan(start);
    return gate.slice(start, end);
  })();

  const script = [
    'set -uo pipefail',
    `ROOT=${shellQuote(repoRoot)}`,
    `APP=${shellQuote(appDir)}`,
    `CI_DIR=${shellQuote(ciDir)}`,
    'GATE_UNIT_SHARDS=3',
    'GATE_VITEST_WORKERS=""',
    'GATE_RUNNER_CORES=16',
    'GATE_WORKER_MODE=""',
    'GATE_LOAD1=""',
    'GATE_BASE_WORKERS=""',
    'GATE_LOAD_CAP=""',
    'GATE_WORKERS_CLAMPED=0',
    'GATE_UNIT_SHARDS_FILE=""',
    'STAGE=unit',
    'RESULTS=()',
    'FAILED=0',
    'fail() { printf "FAIL: %s\\n" "$1" >&2; exit 9; }',
    'worker_calls=0',
    `compute_vitest_workers() {
  worker_calls=$((worker_calls + 1))
  case "$worker_calls" in
    1) GATE_VITEST_WORKERS=8; GATE_LOAD1=0; GATE_BASE_WORKERS=8; GATE_LOAD_CAP=8; GATE_WORKERS_CLAMPED=0; GATE_WORKER_MODE="机器闲，不收紧";;
    2) GATE_VITEST_WORKERS=3; GATE_LOAD1=9; GATE_BASE_WORKERS=8; GATE_LOAD_CAP=3; GATE_WORKERS_CLAMPED=1; GATE_WORKER_MODE="按负载 9 收紧到 3";;
    *) GATE_VITEST_WORKERS=2; GATE_LOAD1=13; GATE_BASE_WORKERS=8; GATE_LOAD_CAP=2; GATE_WORKERS_CLAMPED=1; GATE_WORKER_MODE="按负载 13 收紧到 2";;
  esac
}`,
    block,
    'if run_unit_test_stage 1000; then echo STAGE_OK; else echo STAGE_FAILED; fi',
    'printf "RESULT:%s\\n" "${RESULTS[@]}"',
  ].join('\n');

  const result = spawnSync('bash', ['-c', script], {
    cwd: appDir,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH ?? ''}`,
      FAKE_LIST_FILE: listFile,
      FAKE_LOG: logFile,
      FAKE_APP: appDir,
      FAKE_FAIL_MARKER: failMarker ?? '',
    },
  });
  const calls = readFileSync(logFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as FakeCall);
  return { result, calls, ciDir, appDir };
}
