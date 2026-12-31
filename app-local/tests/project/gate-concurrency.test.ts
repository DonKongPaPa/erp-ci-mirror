// @vitest-environment node
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
  existsSync,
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

/**
 * gate.sh 里算 vitest worker 上限的那一段。单独取算法本身（不含打印那一行），
 * 用假的 nproc / getconf 与环境变量真跑一遍 —— 静态字符串匹配守不住算错的情况。
 */
function workerAlgorithm(): string {
  const start = gate.indexOf('# vitest worker 上限（R-055');
  expect(start, 'gate.sh 里找不到 worker 上限算法。').toBeGreaterThan(-1);
  const end = gate.indexOf('printf \'\\n\\033[36m[gate] vitest worker 上限', start);
  expect(end, 'worker 上限算法的打印行找不到。').toBeGreaterThan(start);
  return gate.slice(start, end);
}

/**
 * R-148 片 B：从 gate.sh 按标记整段抽出重锁实现（清单、持有者读写、等锁上限、
 * 陈旧锁识别、退出清理），用真的 bash / flock 跑行为测试。
 */
function heavyLockBlock(): string {
  const start = gate.indexOf('# >>> R-148 heavy-lock block');
  expect(start, 'gate.sh 里找不到 R-148 heavy-lock block 起点。').toBeGreaterThan(-1);
  const end = gate.indexOf('# <<< R-148 heavy-lock block <<<', start);
  expect(end, 'gate.sh 里找不到 R-148 heavy-lock block 终点。').toBeGreaterThan(start);
  return gate.slice(start, end);
}

const temporary: string[] = [];
const children: ChildProcess[] = [];

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGKILL');
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 2000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

afterEach(async () => {
  await Promise.all(children.splice(0).map((child) => stopChild(child)));
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

function harnessScript(body: string): string {
  return [
    'set -uo pipefail',
    'fail() { printf "\\n[gate] %s\\n" "$1" >&2; exit 1; }',
    'cleanup_test_db_run() { :; }',
    'ROOT="${HARNESS_ROOT:-/tmp/hs-wt-harness}"',
    'STAGE="${HARNESS_STAGE:-unit}"',
    heavyLockBlock(),
    body,
  ].join('\n');
}

function lockEnv(lockFile: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GATE_HEAVY_LOCK: lockFile,
    ...extra,
  };
}

function runHarness(
  lockFile: string,
  body: string,
  options: { extraEnv?: Record<string, string>; timeoutMs?: number } = {},
) {
  const result = spawnSync('bash', ['-c', harnessScript(body)], {
    encoding: 'utf8',
    env: lockEnv(lockFile, options.extraEnv),
    timeout: options.timeoutMs ?? 15_000,
  });
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

async function startHolder(lockFile: string, body: string, extraEnv: Record<string, string> = {}) {
  const dir = tempDir('r148-lock-holder-');
  const script = path.join(dir, 'holder.sh');
  writeFileSync(script, harnessScript(body), { mode: 0o755 });
  const child = spawn('bash', [script], {
    env: lockEnv(lockFile, extraEnv),
    stdio: 'ignore',
  });
  children.push(child);
  return child;
}

async function waitFor(check: () => boolean, timeoutMs: number, message: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(message);
}

function waitForHolderMetadata(lockFile: string, pid: number): Promise<void> {
  return waitFor(
    () => existsSync(lockFile) && readFileSync(lockFile, 'utf8').includes(`pid=${pid}`),
    5000,
    `锁文件在 5 秒内没写出 PID=${pid} 的持有者信息`,
  );
}

type WorkerCase = {
  cores: number;
  ci?: boolean;
  githubActions?: boolean;
  override?: string;
  /**
   * 2026-12-03：本机分支现在按 `/proc/loadavg` 动态收紧 worker（多路 agent 并行时
   * 每路各开 8 worker 会把机器压满、随机哪个测试撞 30s 阈值就红）。
   * 假 PATH 里没法伪造 loadavg，所以算法支持 `HS_GATE_LOAD_OVERRIDE` 注入。
   * 不传这个字段时用 0（= 机器很闲，走原来的「核数减 4、至多 8」）。
   */
  load?: number;
  /** R-148 片 B：pr 档并行度单独算。默认 fast（原算法）。 */
  stage?: string;
  /** R-156 第 8 次批次后：全量单测的本机 worker 上限环境变量覆盖（默认 4）。 */
  unitCap?: string;
};

function runWorkerAlgorithm(options: WorkerCase) {
  const fakeBin = mkdtempSync(path.join(tmpdir(), 'r058-fakebin-'));
  try {
    writeFileSync(path.join(fakeBin, 'nproc'), `#!/bin/sh\necho ${options.cores}\n`, {
      mode: 0o755,
    });
    // getconf 在假 PATH 里总是失败，逼算法走 nproc 那条支路。
    writeFileSync(path.join(fakeBin, 'getconf'), '#!/bin/sh\nexit 1\n', {
      mode: 0o755,
    });
    const env = { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ''}` };
    delete env.CI;
    delete env.GITHUB_ACTIONS;
    delete env.VITEST_MAX_WORKERS;
    delete env.GATE_UNIT_WORKER_CAP;
    // 本机分支的负载收紧：默认 0（机器闲），要测收紧就显式给 load。
    env.HS_GATE_LOAD_OVERRIDE = String(options.load ?? 0);
    if (options.ci) env.CI = 'true';
    if (options.githubActions) env.GITHUB_ACTIONS = 'true';
    if (options.override !== undefined) env.VITEST_MAX_WORKERS = options.override;
    if (options.unitCap !== undefined) env.GATE_UNIT_WORKER_CAP = options.unitCap;
    const script = [
      'set -uo pipefail',
      'GATE_VITEST_WORKERS=""',
      'GATE_RUNNER_CORES=""',
      `STAGE=${JSON.stringify(options.stage ?? 'fast')}`,
      'fail() { printf "FAIL: %s\\n" "$1" >&2; exit 9; }',
      workerAlgorithm(),
      'printf "%s|%s\\n" "${GATE_VITEST_WORKERS:-}" "${GATE_RUNNER_CORES:-}"',
    ].join('\n');
    const result = spawnSync('bash', ['-c', script], { encoding: 'utf8', env });
    return {
      status: result.status,
      output: `${result.stdout}${result.stderr}`.trim(),
    };
  } finally {
    rmSync(fakeBin, { recursive: true, force: true });
  }
}

/**
 * R-055 / R-058 / R-148 闸门的并发治理：多个副本同时跑重阶段会把共享的 16 核机器压满。
 * 这组测试守的是脚本层面的契约 —— 锁覆盖哪些档、等待怎么报、worker 上限怎么传。
 * R-148 片 B：重锁只覆盖全量重阶段（unit / beta / all），等待有上限、打印持有者、
 * 写持有者信息并识别陈旧锁；pr 档并行度单独定（默认 4）。
 */
describe('gate.sh 并发治理（R-055 / R-058 / R-148）', () => {
  it('serializes heavy stages with a shared flock lock', () => {
    expect(
      gate.includes('GATE_HEAVY_LOCK="${GATE_HEAVY_LOCK:-/tmp/hs-gate-heavy.lock}"'),
      '重阶段要用跨副本共用的固定锁文件，不能用每个副本各自的锁。',
    ).toBe(true);
    expect(
      gate.includes('exec 9>>"$GATE_HEAVY_LOCK"'),
      '锁必须绑在文件描述符上，进程退出（含 kill -9）时由内核释放；且用 >> 打开，不能用 > 截断持有者信息。',
    ).toBe(true);
    expect(gate.includes('flock -n 9'), '必须用 flock 抢锁，不能用自建锁目录。').toBe(true);
  });

  it('keeps fast, docs and pr out of the lock and locks before the heavy stages', () => {
    const lockSectionAnchor = '# 重阶段从这里开始排队';
    // 锚点找不到时 indexOf 返回 -1，直接 slice 会得到空串、让下面的 not.toContain 恒真。
    // 先把早退分支与重阶段锚点的位置守住，再按位置切片（fast / docs / pr 早退契约）。
    const fastIdx = gate.indexOf('if [ "$STAGE" = "fast" ]');
    const docsIdx = gate.indexOf('if [ "$STAGE" = "docs" ]', fastIdx + 1);
    const prIdx = gate.indexOf('if [ "$STAGE" = "pr" ]', docsIdx + 1);
    const lockIdx = gate.indexOf(lockSectionAnchor, prIdx + 1);
    expect(fastIdx, 'gate.sh 里找不到 fast 档早退分支。').toBeGreaterThan(-1);
    expect(docsIdx, 'gate.sh 里找不到 docs 档早退分支。').toBeGreaterThan(fastIdx);
    expect(prIdx, 'gate.sh 里找不到 pr 档早退分支。').toBeGreaterThan(docsIdx);
    expect(lockIdx, '抢锁的调用点必须在 fast / docs / pr 的早退之后。').toBeGreaterThan(prIdx);
    const fastBlock = gate.slice(fastIdx, docsIdx);
    expect(
      fastBlock.includes('acquire_heavy_lock'),
      'fast 档是快速反馈，不能也去排队。',
    ).toBe(false);
    const docsBlock = gate.slice(docsIdx, prIdx);
    expect(
      docsBlock.includes('acquire_heavy_lock'),
      'docs 档只跑项目组测试与两个扫描，不入锁。',
    ).toBe(false);
    const prBlock = gate.slice(prIdx, lockIdx);
    expect(
      prBlock.includes('acquire_heavy_lock'),
      'pr 档是合并前档位，不占重锁。',
    ).toBe(false);
    const lintIdx = gate.indexOf('run_stage lint pnpm lint', lockIdx);
    expect(lintIdx, '重阶段的 lint 找不到').toBeGreaterThan(lockIdx);
    const lockSection = gate.slice(lockIdx, lintIdx);
    expect(lockSection, '抢锁必须由 stage_takes_heavy_lock 这一处清单守卫。').toContain(
      'if stage_takes_heavy_lock "$STAGE"; then',
    );
    expect(lockSection, '守卫里必须调用 acquire_heavy_lock。').toContain('acquire_heavy_lock');
    expect(
      gate.indexOf('run_stage typecheck pnpm typecheck', lintIdx),
      '重阶段的 lint 与 typecheck 必须在抢到重锁之后才开始。',
    ).toBeGreaterThan(lintIdx);
  });

  it('重锁只覆盖全量重阶段：stage_takes_heavy_lock 只认 unit / beta / all', () => {
    expect(gate.includes('HEAVY_LOCK_STAGES=(unit beta all)'), '占重锁档位清单应在一处定义。').toBe(
      true,
    );
    for (const stage of ['unit', 'beta', 'all']) {
      const result = runHarness('/tmp/r148-lock-unused', `if stage_takes_heavy_lock ${stage}; then exit 0; else exit 7; fi`);
      expect(result.status, `${stage} 应占重锁：${result.output}`).toBe(0);
    }
    for (const stage of ['fast', 'pr', 'docs', 'stub']) {
      const result = runHarness('/tmp/r148-lock-unused', `if stage_takes_heavy_lock ${stage}; then exit 0; else exit 7; fi`);
      expect(result.status, `${stage} 不应占重锁：${result.output}`).toBe(7);
    }
  });

  it('reports wait progress every 30 seconds', () => {
    expect(
      gate.includes('在等另一个副本的闸门：已等 %d 秒'),
      '等待时必须打印进度行，让用户知道闸门在排队而不是卡死。',
    ).toBe(true);
    expect(gate.includes('waited % 30'), '进度行必须每 30 秒一行。').toBe(true);
    expect(gate.includes('sleep 1'), '抢锁失败后要短睡再试，不能忙等。').toBe(true);
  });

  it('releases the lock on process exit by binding it to a descriptor', () => {
    expect(
      gate.includes('exec 9>>"$GATE_HEAVY_LOCK"'),
      '只有绑在描述符上的 flock 才会被内核在进程退出时释放，且不能截断持有者信息。',
    ).toBe(true);
    expect(
      gate.includes('mkdir "$GATE_HEAVY_LOCK"'),
      '不能改成自建锁目录 —— 被 kill -9 时会留下死锁。',
    ).toBe(false);
  });

  it('等锁默认上限 300 秒、可用 GATE_HEAVY_LOCK_TIMEOUT 覆盖', () => {
    expect(
      gate.includes('GATE_HEAVY_LOCK_TIMEOUT="${GATE_HEAVY_LOCK_TIMEOUT:-300}"'),
      '等锁必须默认 300 秒上限，并允许环境变量覆盖。',
    ).toBe(true);
    const dir = tempDir('r148-lock-env-');
    const lockFile = path.join(dir, 'heavy.lock');
    const result = runHarness(lockFile, 'acquire_heavy_lock; cat "$GATE_HEAVY_LOCK"; printf LOCKED', {
      extraEnv: { GATE_HEAVY_LOCK_TIMEOUT: '1' },
    });
    expect(result.status, `拿空闲锁应成功：${result.output}`).toBe(0);
    expect(result.output).toContain('LOCKED');
    expect(result.output).toContain('pid=');
    expect(result.output).toContain('worktree=/tmp/hs-wt-harness');
    expect(result.output).toContain('stage=unit');
    expect(result.output).toContain('started_at=');
    expect(result.output).toContain('started_epoch=');
  });

  it('拿到锁写持有者、释放时清掉', async () => {
    const dir = tempDir('r148-lock-holder-global-');
    const lockFile = path.join(dir, 'heavy.lock');
    const holder = await startHolder(
      lockFile,
      'acquire_heavy_lock; printf LOCKED; sleep 0.8 9>&-',
      { HARNESS_ROOT: '/tmp/hs-wt-holder-release', HARNESS_STAGE: 'all' },
    );
    await waitForHolderMetadata(lockFile, holder.pid ?? -1);
    const held = readFileSync(lockFile, 'utf8');
    expect(held).toContain(`pid=${holder.pid}`);
    expect(held).toContain('worktree=/tmp/hs-wt-holder-release');
    expect(held).toContain('stage=all');
    expect(held).toMatch(/started_at=\d{4}-\d{2}-\d{2}T/u);
    expect(held).toMatch(/started_epoch=\d+/u);
    const exitCode = await new Promise<number | null>((resolve) => holder.once('exit', resolve));
    expect(exitCode, '持有者应正常退出').toBe(0);
    expect(readFileSync(lockFile, 'utf8'), '正常退出必须清掉锁文件里的持有者信息').toBe('');
    const again = runHarness(lockFile, 'acquire_heavy_lock; printf AGAIN');
    expect(again.status, `释放后应能立即再拿锁：${again.output}`).toBe(0);
    expect(again.output).toContain('AGAIN');
  });

  it('在上限内等到释放并继续', async () => {
    const dir = tempDir('r148-lock-wait-');
    const lockFile = path.join(dir, 'heavy.lock');
    const holder = await startHolder(
      lockFile,
      'acquire_heavy_lock; printf LOCKED; sleep 1.5 9>&-',
      { HARNESS_ROOT: '/tmp/hs-wt-wait-holder', HARNESS_STAGE: 'unit' },
    );
    await waitForHolderMetadata(lockFile, holder.pid ?? -1);
    const started = Date.now();
    const waiter = runHarness(lockFile, 'acquire_heavy_lock; printf ACQUIRED', {
      extraEnv: { GATE_HEAVY_LOCK_TIMEOUT: '10', HARNESS_ROOT: '/tmp/hs-wt-wait-waiter' },
    });
    const elapsed = Date.now() - started;
    expect(waiter.status, `上限内应等到并继续：${waiter.output}`).toBe(0);
    expect(waiter.output).toContain('ACQUIRED');
    expect(elapsed, '必须真的等过持有者。').toBeGreaterThanOrEqual(1000);
    expect(waiter.output, '等待进度要带上持有者信息。').toContain(
      `在等另一个副本的闸门：已等 0 秒（持有者：PID=${holder.pid}`,
    );
    expect(waiter.output).toContain('阶段=unit');
  });

  it('超时判失败并打印持有者（PID / 副本 / 阶段 / 已持有时长）', async () => {
    const dir = tempDir('r148-lock-timeout-');
    const lockFile = path.join(dir, 'heavy.lock');
    const holder = await startHolder(
      lockFile,
      'acquire_heavy_lock; printf LOCKED; exec sleep 30',
      { HARNESS_ROOT: '/tmp/hs-wt-timeout-holder', HARNESS_STAGE: 'unit' },
    );
    await waitForHolderMetadata(lockFile, holder.pid ?? -1);
    const started = Date.now();
    const waiter = runHarness(lockFile, 'acquire_heavy_lock; printf SHOULD_NOT_ACQUIRE', {
      extraEnv: { GATE_HEAVY_LOCK_TIMEOUT: '1', HARNESS_ROOT: '/tmp/hs-wt-timeout-waiter' },
    });
    const elapsed = Date.now() - started;
    expect(waiter.status, `超时必须非 0 退出：${waiter.output}`).not.toBe(0);
    expect(elapsed, '超时应在上限附近发生，不是无限等。').toBeLessThan(5000);
    expect(waiter.output).toContain('等锁超时');
    expect(waiter.output).toContain(`PID=${holder.pid}`);
    expect(waiter.output).toContain('副本=/tmp/hs-wt-timeout-holder');
    expect(waiter.output).toContain('阶段=unit');
    expect(waiter.output).toMatch(/已持有=\d+ 秒/u);
    expect(waiter.output).not.toContain('SHOULD_NOT_ACQUIRE');
    expect(readFileSync(lockFile, 'utf8')).toContain(`pid=${holder.pid}`);
  });

  it('持有者进程死了（kill -9）识别为陈旧锁并清掉，不再挡住下一个', async () => {
    const dir = tempDir('r148-lock-stale-');
    const lockFile = path.join(dir, 'heavy.lock');
    const holder = await startHolder(
      lockFile,
      'acquire_heavy_lock; printf LOCKED; exec sleep 30',
      { HARNESS_ROOT: '/tmp/hs-wt-stale-holder', HARNESS_STAGE: 'beta' },
    );
    await waitForHolderMetadata(lockFile, holder.pid ?? -1);
    const deadPid = holder.pid;
    holder.kill('SIGKILL');
    await new Promise<void>((resolve) => holder.once('exit', () => resolve()));
    expect(readFileSync(lockFile, 'utf8'), 'kill -9 不会跑 trap，持有者信息会残留。').toContain(
      `pid=${deadPid}`,
    );
    const next = runHarness(lockFile, 'acquire_heavy_lock; printf ACQUIRED_AFTER_STALE', {
      extraEnv: { GATE_HEAVY_LOCK_TIMEOUT: '2', HARNESS_ROOT: '/tmp/hs-wt-stale-waiter' },
    });
    expect(next.status, `死进程不能一直占着锁：${next.output}`).toBe(0);
    expect(next.output, '必须识别并报告陈旧锁。').toContain('发现陈旧锁');
    expect(next.output).toContain(`PID=${deadPid}`);
    expect(next.output).toContain('ACQUIRED_AFTER_STALE');
  });

  it('caps workers locally but not on CI, floor 2, with an override', () => {
    expect(
      gate.includes('${VITEST_MAX_WORKERS:-}'),
      '必须留 VITEST_MAX_WORKERS 给 CI 覆盖。',
    ).toBe(true);
    expect(
      gate.includes('本机留 4 核给桌面'),
      '本机必须留 4 核给桌面（R-055 的初衷不变）。',
    ).toBe(true);
    expect(gate.includes('CI 上不留核'), 'CI 上不能留核给桌面。').toBe(true);
    expect(
      gate.includes('GATE_VITEST_WORKERS=$((GATE_RUNNER_CORES - 4))'),
      '本机默认必须是核数减 4。',
    ).toBe(true);
    expect(
      gate.includes('GATE_VITEST_WORKERS="$GATE_RUNNER_CORES"'),
      'CI 默认必须直接取核数，不再减 4。',
    ).toBe(true);
    expect(
      gate.includes('[ "$GATE_VITEST_WORKERS" -lt 2 ]'),
      'worker 数至少 2，不能低到失去并发。',
    ).toBe(true);
    const ciBranch = gate.slice(
      gate.indexOf('if [ "${CI:-0}" = "true" ]'),
      gate.indexOf('[ "$GATE_VITEST_WORKERS" -lt 2 ]'),
    );
    expect(
      ciBranch.includes('-gt 8'),
      '本机至多 8 的绝对上限不能套到 CI 的核数上。',
    ).toBe(false);
  });

  it('本机 16 核 → 8：留 4 核给桌面、至多 8', () => {
    const result = runWorkerAlgorithm({ cores: 16 });
    expect(result.status, `脚本退出 ${result.status}；${result.output}`).toBe(0);
    expect(result.output, '期望 worker=8、核数=16').toBe('8|16');
  });

  it('本机 6 核 → 2：下限照旧钳住', () => {
    const result = runWorkerAlgorithm({ cores: 6 });
    expect(result.status, `脚本退出 ${result.status}；${result.output}`).toBe(0);
    expect(result.output, '期望 worker=2、核数=6').toBe('2|6');
  });

  // 2026-12-03：多路 agent 并行时，每路 gate 都以为自己是独占的，各开 8 worker 把机器压满。
  // #757 两轮 gate 各 6 条 30s 超时、**失败文件每轮不同** —— 就是同一个并发模式。
  // 本机分支改成按当前负载收紧：负载越高 worker 越少，避免各自为战把机器打死。
  it('本机 16 核、负载 0 → 仍 8：机器闲时不收紧', () => {
    const result = runWorkerAlgorithm({ cores: 16, load: 0 });
    expect(result.output, '负载 0 应保持至多 8').toBe('8|16');
  });

  it('本机 16 核、负载 5 → 4：轻负载收紧一档', () => {
    const result = runWorkerAlgorithm({ cores: 16, load: 5 });
    expect(result.output, '负载 ≥4 收紧到 4').toBe('4|16');
  });

  it('本机 16 核、负载 10 → 3：中负载再收紧', () => {
    const result = runWorkerAlgorithm({ cores: 16, load: 10 });
    expect(result.output, '负载 ≥8 收紧到 3').toBe('3|16');
  });

  it('本机 16 核、负载 20 → 2：重负载压到下限', () => {
    const result = runWorkerAlgorithm({ cores: 16, load: 20 });
    expect(result.output, '负载 ≥12 收紧到 2').toBe('2|16');
  });

  it('pr 档本机 16 核、负载 0 → 4：合并前档位默认 4 并行', () => {
    const result = runWorkerAlgorithm({ cores: 16, stage: 'pr', load: 0 });
    expect(result.status, `脚本退出 ${result.status}；${result.output}`).toBe(0);
    expect(result.output, 'pr 档默认 4').toBe('4|16');
  });

  it('pr 档负载不高时保持 4（负载 5 / 10 都不收紧）', () => {
    for (const load of [5, 10]) {
      const result = runWorkerAlgorithm({ cores: 16, stage: 'pr', load });
      expect(result.output, `pr 档负载 ${load} 应保持 4`).toBe('4|16');
    }
  });

  it('pr 档负载很高（≥12）才收紧到 2', () => {
    for (const load of [12, 20]) {
      const result = runWorkerAlgorithm({ cores: 16, stage: 'pr', load });
      expect(result.output, `pr 档负载 ${load} 收紧到 2`).toBe('2|16');
    }
  });

  it('pr 档本机 6 核 → 2：仍受核数减 4 与下限 2 约束', () => {
    const result = runWorkerAlgorithm({ cores: 6, stage: 'pr', load: 0 });
    expect(result.output, 'pr 档小机器下限 2').toBe('2|6');
  });

  it('pr 档在 CI 上不按负载收紧：4 核 → 4', () => {
    const result = runWorkerAlgorithm({ cores: 4, stage: 'pr', ci: true, load: 30 });
    expect(result.output, 'CI 上 pr 档默认 4 且不按负载收紧').toBe('4|4');
  });

  it('显式 VITEST_MAX_WORKERS 优先于 pr 档默认与负载收紧', () => {
    const result = runWorkerAlgorithm({ cores: 16, stage: 'pr', load: 20, override: '6' });
    expect(result.output, '显式覆盖不被 pr 档改写').toBe('6|16');
  });

  it('全量 unit/beta/all 的本机上限是 4（R-156 第 8 次后收紧），负载阶梯照旧', () => {
    for (const stage of ['unit', 'beta', 'all']) {
      const result = runWorkerAlgorithm({ cores: 16, stage, load: 0 });
      expect(
        result.output,
        `全量单测（${stage}）的本机上限必须是 4：8 个 worker 本身会把 16 核 load 从 2 顶到 9–10。`,
      ).toBe('4|16');
    }
    // 收紧阶梯保留：≥4 → 4、≥8 → 3、≥12 → 2。
    expect(runWorkerAlgorithm({ cores: 16, stage: 'unit', load: 5 }).output).toBe('4|16');
    expect(runWorkerAlgorithm({ cores: 16, stage: 'unit', load: 8 }).output).toBe('3|16');
    expect(runWorkerAlgorithm({ cores: 16, stage: 'unit', load: 12 }).output).toBe('2|16');
    // fast / docs 档不动，上限仍是 8。
    for (const stage of ['fast', 'docs']) {
      expect(
        runWorkerAlgorithm({ cores: 16, stage, load: 0 }).output,
        `${stage} 档不套用全量单测的上限 4。`,
      ).toBe('8|16');
    }
  });

  it('全量单测上限可用 GATE_UNIT_WORKER_CAP 覆盖（默认 4，至少 2）', () => {
    expect(
      runWorkerAlgorithm({ cores: 16, stage: 'unit', load: 0, unitCap: '6' }).output,
    ).toBe('6|16');
    // 覆盖后的上限仍受负载阶梯约束：≥4 收紧到 4。
    expect(
      runWorkerAlgorithm({ cores: 16, stage: 'unit', load: 5, unitCap: '6' }).output,
    ).toBe('4|16');
    for (const unitCap of ['0', '1', 'abc']) {
      const result = runWorkerAlgorithm({ cores: 16, stage: 'unit', load: 0, unitCap });
      expect(result.status, `非法 GATE_UNIT_WORKER_CAP=${unitCap} 必须报错。`).not.toBe(0);
    }
  });

  it('CI 上不按负载收紧：CI 的判据要可复现', () => {
    const result = runWorkerAlgorithm({ cores: 8, ci: true, load: 30 });
    expect(result.output, 'CI 上负载再高也不收紧').toBe('8|8');
  });

  it('显式 VITEST_MAX_WORKERS 优先于负载收紧', () => {
    const result = runWorkerAlgorithm({ cores: 16, load: 20, override: '6' });
    expect(result.output, '显式覆盖不被负载改写').toBe('6|16');
  });

  it('CI 4 核 → 4：CI=true 与 GITHUB_ACTIONS=true 都不留核', () => {
    for (const options of [{ cores: 4, ci: true }, { cores: 4, githubActions: true }]) {
      const result = runWorkerAlgorithm(options);
      expect(result.status, `脚本退出 ${result.status}；${result.output}`).toBe(0);
      expect(result.output, '期望 worker=4、核数=4').toBe('4|4');
    }
  });

  it('显式 VITEST_MAX_WORKERS=3 → 3', () => {
    const result = runWorkerAlgorithm({ cores: 16, override: '3' });
    expect(result.status, `脚本退出 ${result.status}；${result.output}`).toBe(0);
    expect(result.output, '显式覆盖优先，核数仍写进判据').toBe('3|16');
  });

  it('verdict.json 记下生效的 worker 上限与核数', () => {
    const outDir = mkdtempSync(path.join(tmpdir(), 'r058-verdict-'));
    try {
      const out = path.join(outDir, 'verdict.json');
      const result = spawnSync(
        process.execPath,
        [
          path.join(repoRoot, 'scripts', 'ci', 'verdict.mjs'),
          '--stage', 'fast',
          '--out', out,
          '--vitest-max-workers', '4',
          '--cores', '4',
          '--result', 'lint=passed:1',
          '--result', 'component-check=passed:1',
          '--result', 'test=passed:1',
        ],
        { encoding: 'utf8' },
      );
      expect(result.status, `verdict.mjs 退出 ${result.status}；${result.stderr}`).toBe(0);
      const verdict = JSON.parse(readFileSync(out, 'utf8')) as {
        runner: { vitestMaxWorkers?: number; cores?: number };
      };
      expect(verdict.runner.vitestMaxWorkers).toBe(4);
      expect(verdict.runner.cores).toBe(4);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it('does not leak the lock descriptor to child processes', () => {
    expect(
      gate.includes('if "$@" 9>&-; then'),
      'run_stage 启动的子进程不能继承锁描述符，否则闸门被 kill -9 后锁会被子进程继续持有。',
    ).toBe(true);
    expect(
      gate.includes('--outputFile.json="$shard_report" 9>&-; then'),
      '全量单测各分片进程也不能继承锁描述符。',
    ).toBe(true);
    expect(
      gate.includes('"$CI_DIR/vitest.json" 9>&-; then'),
      '合并分片报告的进程也不能继承锁描述符。',
    ).toBe(true);
    expect(
      (gate.match(/9>&-/gu) ?? []).length,
      'lint、typecheck、组件检查、vitest、verdict 等子进程都要关掉锁描述符。',
    ).toBeGreaterThanOrEqual(8);
  });

  it('passes the cap to every vitest run', () => {
    const runs = [...gate.matchAll(/pnpm exec vitest run[^\n]*/gu)].map((m) => m[0]);
    expect(
      runs.length,
      'fast 档两次、pr 档一次、docs 档一次、unit/beta/all 一次，至少五处调用。',
    ).toBeGreaterThanOrEqual(5);
    for (const run of runs) {
      expect(
        run.includes('--maxWorkers="$GATE_VITEST_WORKERS"'),
        `这次 vitest 调用没有带上 worker 上限：${run}`,
      ).toBe(true);
    }
  });
});
