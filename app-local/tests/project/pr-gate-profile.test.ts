// @vitest-environment node
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * R-148 闸门瘦身片 A 守门（片 B 补 pending-button 直接引用登记）：
 *   - 选测补洞（空改动失败、doc-only selected=0、单文件零派生失败、allowZeroTests、
 *     共用组件不能只靠文件名、pr 档允许落 client-shared）
 *   - `gate.sh pr` 的固定最有与风险组规则（每个组一条触发条件，含 pending-button.tsx）
 *   - 判据的 profile / selectedFiles / selectedTests / changedFiles / riskGroups 字段
 */
const repoRoot = path.resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '../../..',
);
const selector = path.join(repoRoot, 'scripts', 'ci', 'select-tests.mjs');
const planner = path.join(repoRoot, 'scripts', 'ci', 'pr-plan.mjs');
const verdictScript = path.join(repoRoot, 'scripts', 'ci', 'verdict.mjs');
const realNodeModules = path.join(repoRoot, 'app-local', 'node_modules');
const realMapping = JSON.parse(
  readFileSync(path.join(repoRoot, 'scripts', 'ci', 'test-modules.json'), 'utf8'),
);
const realRegistry = JSON.parse(
  readFileSync(path.join(repoRoot, 'scripts', 'ci', 'source-test-registry.json'), 'utf8'),
);
const gateSource = readFileSync(path.join(repoRoot, 'scripts', 'ci', 'gate.sh'), 'utf8');

const temporary: string[] = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

function git(root: string, args: string[]): string {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  expect(result.status, `git ${args.join(' ')} 失败：${result.stderr ?? ''}`).toBe(0);
  return (result.stdout ?? '').trim();
}

function write(root: string, relative: string, content: string): void {
  const target = path.join(root, relative);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
}

const FIXTURE_MAPPING = {
  version: 1,
  preciseLimit: 0,
  stemSuffixes: ['resources', 'schemas', 'provider', 'providers'],
  docOnlyPatterns: ['*.md', 'app-local/**/*.md', 'wiki/**'],
  testRoots: ['tests/server', 'tests/client', 'tests/project'],
  testFilePattern: 'app-local/tests/**/*.test.{ts,tsx}',
  stopwords: ['index', 'client', 'server', 'tests', 'test', 'pages', 'components', 'lib'],
  sharedComponentPatterns: ['app-local/client/components/**'],
  fixedGroups: {},
  rules: [
    {
      id: 'testFile',
      paths: ['app-local/tests/**'],
      derive: 'testFile',
      searchRoots: ['tests/server', 'tests/client', 'tests/project'],
    },
    {
      id: 'serverModule',
      paths: ['app-local/server/**'],
      derive: 'moduleTokens',
      searchRoots: ['tests/server', 'tests/client'],
    },
    {
      id: 'clientArea',
      paths: ['app-local/client/**'],
      derive: 'moduleTokens',
      searchRoots: ['tests/client'],
    },
  ],
};

const FIXTURE_REGISTRY = { version: 1, entries: [] as unknown[], allowZeroTests: [] as unknown[] };

function makeRepo(
  mapping: unknown = FIXTURE_MAPPING,
  registry: unknown = FIXTURE_REGISTRY,
): { root: string; base: string } {
  const root = tempDir('r148-select-');
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['config', 'user.email', 'r148@agents.invalid']);
  git(root, ['config', 'user.name', 'r148']);
  git(root, ['config', 'commit.gpgsign', 'false']);
  write(root, 'app-local/README.md', '# fixture\n');
  symlinkSync(realNodeModules, path.join(root, 'app-local', 'node_modules'), 'dir');
  write(
    root,
    'app-local/vitest.config.mts',
    [
      "import { defineConfig } from 'vitest/config';",
      'export default defineConfig({',
      "  test: { root: new URL('.', import.meta.url).pathname, include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'], passWithNoTests: true },",
      '});',
      '',
    ].join('\n'),
  );
  write(root, 'scripts/ci/test-modules.json', `${JSON.stringify(mapping, null, 2)}\n`);
  write(root, 'scripts/ci/source-test-registry.json', `${JSON.stringify(registry, null, 2)}\n`);
  write(
    root,
    'app-local/tests/baseline.test.ts',
    "import { expect, it } from 'vitest';\nit('baseline', () => expect(1).toBe(1));\n",
  );
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'baseline']);
  return { root, base: git(root, ['rev-parse', 'HEAD']) };
}

function commitAll(root: string): string {
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'fixtures']);
  return git(root, ['rev-parse', 'HEAD']);
}

function testFile(root: string, name: string, imports?: string): string {
  const relative = `app-local/tests/${name}`;
  write(
    root,
    relative,
    `${imports ? `import * as source from '${imports}';\n` : 'const source = 1;\n'}import { expect, it } from 'vitest';\nit('fixture', () => { expect(source).toBeTruthy(); });\n`,
  );
  return `tests/${name}`;
}

function runSelector(
  root: string,
  args: string[],
): { status: number; output: string; selection: any } {
  const out = path.join(root, '.ci-selected.json');
  const result = spawnSync(
    process.execPath,
    [selector, '--root', root, '--out', out, ...args],
    { encoding: 'utf8', cwd: root },
  );
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  const selection = (() => {
    try {
      return JSON.parse(readFileSync(out, 'utf8'));
    } catch {
      return null;
    }
  })();
  return { status: result.status ?? -1, output, selection };
}

function runPlan(changed: string[]) {
  const out = path.join(tempDir('r148-plan-'), 'plan.json');
  const args = [planner, '--root', repoRoot, '--out', out];
  for (const file of changed) args.push('--changed', file);
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  expect(result.status, `pr-plan 退出 ${result.status}：${result.stdout}${result.stderr}`).toBe(0);
  return JSON.parse(readFileSync(out, 'utf8')) as {
    riskGroups: string[];
    tests: string[];
    testCount: number;
    groups: Array<{ id: string; triggerFiles: string[]; testCount: number; estimatedSeconds: number | null }>;
  };
}

describe('闸门瘦身 选测补洞', () => {
  it('空改动在普通模式直接失败（GATE_NO_CHANGES）', () => {
    const { root, base } = makeRepo();
    const result = runSelector(root, ['--base', base]);
    expect(result.status, `输出：${result.output}`).not.toBe(0);
    expect(result.output).toContain('GATE_NO_CHANGES');
  });

  it('纯文档改动明确记 doc-only 与 selected=0', () => {
    const { root, base } = makeRepo();
    write(root, 'app-local/note.md', '# 文档\n');
    const result = runSelector(root, ['--base', base]);
    expect(result.status, `输出：${result.output}`).toBe(0);
    expect(result.selection.mode, `输出：${result.output}`).toBe('doc-only');
    expect(result.selection.count, `输出：${result.output}`).toBe(0);
    expect(result.selection.tests, `输出：${result.output}`).toEqual([]);
    expect(result.output, `输出：${result.output}`).toContain('SELECTED=0');
  });

  it('单个源文件零派生失败，不被另一个改动文件凑出的测试掩盖', () => {
    const { root } = makeRepo();
    write(root, 'app-local/server/covered.ts', 'export const covered = 1;\n');
    testFile(root, 'server/covered.test.ts', '../../server/covered');
    const base = commitAll(root);

    write(root, 'app-local/server/covered.ts', 'export const covered = 2;\n');
    write(root, 'app-local/server/orphan.ts', 'export const orphan = 1;\n');
    const result = runSelector(root, ['--base', base]);
    expect(result.status, `输出：${result.output}`).not.toBe(0);
    expect(result.output, `输出：${result.output}`).toContain('GATE_ZERO_SELECTION');
    expect(result.output, `输出：${result.output}`).toContain('app-local/server/orphan.ts');
    expect(result.output, `输出：${result.output}`).not.toContain('GATE_ZERO_SELECTION: app-local/server/covered.ts');
  });

  it('登记表 allowZeroTests 写明理由可放行零派生，并写进 selection 的 fileCoverage', () => {
    const registry = {
      version: 1,
      entries: [],
      allowZeroTests: [
        {
          id: 'pureConfig',
          sources: ['app-local/server/orphan.ts'],
          reason: '纯常量配置，无测试直接引用',
        },
      ],
    };
    const { root, base } = makeRepo(FIXTURE_MAPPING, registry);
    write(root, 'app-local/server/orphan.ts', 'export const orphan = 1;\n');
    const result = runSelector(root, ['--base', base]);
    expect(result.status, `输出：${result.output}`).toBe(0);
    expect(result.selection.count, `输出：${result.output}`).toBe(0);
    expect(result.selection.fileCoverage['app-local/server/orphan.ts'].coveredBy, `输出：${result.output}`).toBe(
      'allow-zero-tests',
    );
    expect(result.selection.fileCoverage['app-local/server/orphan.ts'].reason, `输出：${result.output}`).toBe(
      '纯常量配置，无测试直接引用',
    );
  });

  it('共用组件只靠文件名匹配失败；登记到直接引用它的测试才通过', () => {
    const { root, base } = makeRepo();
    const matchedByName = testFile(root, 'client/widget.test.ts');
    const baseWithTest = commitAll(root);
    void base;
    write(root, 'app-local/client/components/widget.ts', 'export const widget = 1;\n');
    const red = runSelector(root, ['--base', baseWithTest]);
    expect(red.status, `输出：${red.output}`).not.toBe(0);
    expect(red.output, `输出：${red.output}`).toContain('GATE_SHARED_COMPONENT_UNREGISTERED');
    expect(red.output, `输出：${red.output}`).toContain('app-local/client/components/widget.ts');

    const registry = {
      version: 1,
      entries: [
        {
          id: 'widget',
          sources: ['app-local/client/components/widget.ts'],
          tests: [matchedByName, 'tests/client/widget-extra.test.ts'],
        },
      ],
      allowZeroTests: [],
    };
    const second = makeRepo(FIXTURE_MAPPING, registry);
    const firstTest = testFile(second.root, 'client/widget.test.ts');
    const secondTest = testFile(second.root, 'client/widget-extra.test.ts');
    const secondBase = commitAll(second.root);
    write(second.root, 'app-local/client/components/widget.ts', 'export const widget = 2;\n');
    const green = runSelector(second.root, ['--base', secondBase]);
    expect(green.status, `输出：${green.output}`).toBe(0);
    expect(green.selection.tests, `输出：${green.output}`).toEqual([firstTest, secondTest].sort());
    expect(
      green.selection.fileCoverage['app-local/client/components/widget.ts'].coveredBy,
      `输出：${green.output}`,
    ).toBe('shared-component-registered');
  });

  it('pr 档允许共用组件落 client-shared 组（fast 仍要求登记）', () => {
    const { root, base } = makeRepo();
    testFile(root, 'client/widget.test.ts');
    const baseWithTest = commitAll(root);
    void base;
    write(root, 'app-local/client/components/widget.ts', 'export const widget = 1;\n');
    const result = runSelector(root, ['--profile', 'pr', '--base', baseWithTest]);
    expect(result.status, `输出：${result.output}`).toBe(0);
    expect(
      result.selection.fileCoverage['app-local/client/components/widget.ts'].coveredBy,
      `输出：${result.output}`,
    ).toBe('risk-group:client-shared');
  });

  it('真仓库登记表登记了 data-table 目录的直接引用测试（回放 #1116 的基础）', () => {
    const entry = realRegistry.entries.find(
      (item: { id: string }) => item.id === 'dataTable',
    );
    expect(entry, '登记表必须保留 dataTable 条目').toBeDefined();
    expect(entry?.sources).toEqual(['app-local/client/components/data-table/**']);
    expect(entry?.tests).toHaveLength(10);
    for (const test of entry?.tests ?? []) {
      expect(existsSync(path.join(repoRoot, 'app-local', test)), `登记的测试不存在：${test}`).toBe(
        true,
      );
    }

    const root = tempDir('r148-datatable-');
    git(root, ['init', '-q', '-b', 'main']);
    git(root, ['config', 'user.email', 'r148@agents.invalid']);
    git(root, ['config', 'user.name', 'r148']);
    git(root, ['config', 'commit.gpgsign', 'false']);
    write(root, 'app-local/README.md', '# fixture\n');
    symlinkSync(realNodeModules, path.join(root, 'app-local', 'node_modules'), 'dir');
    write(
      root,
      'app-local/vitest.config.mts',
      [
        "import { defineConfig } from 'vitest/config';",
        'export default defineConfig({',
        "  test: { root: new URL('.', import.meta.url).pathname, include: ['tests/**/*.test.tsx'], passWithNoTests: true },",
        '});',
        '',
      ].join('\n'),
    );
    write(root, 'scripts/ci/test-modules.json', `${JSON.stringify(realMapping, null, 2)}\n`);
    write(
      root,
      'scripts/ci/source-test-registry.json',
      `${JSON.stringify({ version: 1, entries: [entry], allowZeroTests: [] }, null, 2)}\n`,
    );
    for (const test of entry?.tests ?? []) testFile(root, test.slice('tests/'.length));
    git(root, ['add', '-A']);
    git(root, ['commit', '-qm', 'baseline']);
    const base = git(root, ['rev-parse', 'HEAD']);
    write(
      root,
      'app-local/client/components/data-table/data-table.tsx',
      'export const DataTable = () => null;\n',
    );
    const result = runSelector(root, ['--base', base]);
    expect(result.status, `输出：${result.output}`).toBe(0);
    for (const test of entry?.tests ?? []) {
      expect(result.selection.tests, `输出：${result.output}`).toContain(test);
    }
  });

  it('共用测试辅助件（tests/helpers/**）快速档未登记失败并提示合并前档落组，pr 档落 test-helpers 组', () => {
    const { root } = makeRepo(realMapping, FIXTURE_REGISTRY);
    testFile(root, 'server/helper-consumer.test.ts', '../helpers/test-app');
    const base = commitAll(root);
    write(root, 'app-local/tests/helpers/test-app.ts', 'export const createTestApp = () => null;\n');
    const fast = runSelector(root, ['--base', base]);
    expect(fast.status, `输出：${fast.output}`).not.toBe(0);
    expect(fast.output, `输出：${fast.output}`).toContain('GATE_SHARED_COMPONENT_UNREGISTERED');
    expect(fast.output, `输出：${fast.output}`).toContain('app-local/tests/helpers/test-app.ts');
    expect(fast.output, `输出：${fast.output}`).toContain('合并前档会落组');
    expect(fast.output, `输出：${fast.output}`).toContain('test-helpers');
    const pr = runSelector(root, ['--profile', 'pr', '--base', base]);
    expect(pr.status, `输出：${pr.output}`).toBe(0);
    expect(
      pr.selection.fileCoverage['app-local/tests/helpers/test-app.ts'].coveredBy,
      `输出：${pr.output}`,
    ).toBe('risk-group:test-helpers');
  });

  it('真仓库 pr-plan：改 tests/helpers/** 命中 test-helpers 组并覆盖辅助契约与样本测试', () => {
    for (const file of [
      'app-local/tests/helpers/test-app.ts',
      'app-local/tests/helpers/authenticated-client.tsx',
      'app-local/tests/helpers/template-db.ts',
    ]) {
      const plan = runPlan([file]);
      expect(plan.riskGroups, `${file} 命中组：${plan.riskGroups.join(',')}`).toEqual(['test-helpers']);
      expect(plan.tests, `${file} 组测试：${plan.tests.slice(0, 5).join(', ')}`).toEqual(
        expect.arrayContaining([
          'tests/server/test-app-teardown.test.ts',
          'tests/server/template-db.test.ts',
          'tests/client/authenticated-client-fixture.test.tsx',
        ]),
      );
      expect(plan.testCount, `${file} 组不能只有一两个文件：${plan.testCount}`).toBeGreaterThanOrEqual(
        15,
      );
    }
  });

  it('真仓库登记表登记了 pending-button 的直接引用测试（D-318）', () => {
    const entry = realRegistry.entries.find(
      (item: { id: string }) => item.id === 'pendingButton',
    );
    expect(entry, '登记表必须保留 pendingButton 条目').toBeDefined();
    expect(entry?.sources).toEqual(['app-local/client/components/pending-button.tsx']);
    expect(entry?.tests).toEqual(['tests/client/pending-button.test.tsx']);
    for (const test of entry?.tests ?? []) {
      expect(existsSync(path.join(repoRoot, 'app-local', test)), `登记的测试不存在：${test}`).toBe(
        true,
      );
    }

    const root = tempDir('r148-pending-button-');
    git(root, ['init', '-q', '-b', 'main']);
    git(root, ['config', 'user.email', 'r148@agents.invalid']);
    git(root, ['config', 'user.name', 'r148']);
    git(root, ['config', 'commit.gpgsign', 'false']);
    write(root, 'app-local/README.md', '# fixture\n');
    symlinkSync(realNodeModules, path.join(root, 'app-local', 'node_modules'), 'dir');
    write(
      root,
      'app-local/vitest.config.mts',
      [
        "import { defineConfig } from 'vitest/config';",
        'export default defineConfig({',
        "  test: { root: new URL('.', import.meta.url).pathname, include: ['tests/**/*.test.tsx'], passWithNoTests: true },",
        '});',
        '',
      ].join('\n'),
    );
    write(root, 'scripts/ci/test-modules.json', `${JSON.stringify(realMapping, null, 2)}\n`);
    write(
      root,
      'scripts/ci/source-test-registry.json',
      `${JSON.stringify({ version: 1, entries: [entry], allowZeroTests: [] }, null, 2)}\n`,
    );
    const registeredTest = testFile(root, 'client/pending-button.test.tsx');
    git(root, ['add', '-A']);
    git(root, ['commit', '-qm', 'baseline']);
    const base = git(root, ['rev-parse', 'HEAD']);
    write(
      root,
      'app-local/client/components/pending-button.tsx',
      'export const PendingButton = () => null;\n',
    );
    const result = runSelector(root, ['--base', base]);
    expect(result.status, `输出：${result.output}`).toBe(0);
    expect(result.selection.tests, `输出：${result.output}`).toEqual([registeredTest]);
    expect(
      result.selection.fileCoverage['app-local/client/components/pending-button.tsx'].coveredBy,
      `输出：${result.output}`,
    ).toBe('shared-component-registered');
  });
});

describe('闸门瘦身 风险组触发条件（每个组一条）', () => {
  it('db-migrations：改动迁移或种子脚本触发迁移组', () => {
    const migration = runPlan(['app-local/database/main/migrations/202601010001_probe.ts']);
    expect(migration.riskGroups, `命中组：${migration.riskGroups.join(',')}`).toContain(
      'db-migrations',
    );
    expect(migration.tests).toContain('tests/database/schema-snapshot.test.ts');

    const seed = runPlan(['app-local/database/main/seeds/202601010001_seed_probe.ts']);
    expect(seed.riskGroups, `命中组：${seed.riskGroups.join(',')}`).toContain('db-migrations');
  });

  it('db-authz：授权、权限集、角色/授权种子、升级命令触发授权组', () => {
    for (const file of [
      'app-local/cli/authz/upgrade-r132.ts',
      'app-local/server/providers/authorization-resources.ts',
      'app-local/server/config/authorization.ts',
      'app-local/database/main/seeds/202611240001_seed_business_permission_sets.ts',
      'app-local/database/main/seeds/202612200001_seed_after_sales_role.ts',
      'app-local/database/main/seeds/202612040001_seed_oqc_manager.ts',
    ]) {
      const plan = runPlan([file]);
      expect(plan.riskGroups, `${file} 命中组：${plan.riskGroups.join(',')}`).toContain('db-authz');
    }
    const onlyMigration = runPlan(['app-local/database/main/migrations/202601010001_probe.ts']);
    expect(
      onlyMigration.riskGroups,
      `迁移目录不该单独触发 db-authz：${onlyMigration.riskGroups.join(',')}`,
    ).not.toContain('db-authz');
  });

  it('client-shared：pending-button 与 components/lib/hooks 按目录覆盖，跑整个 tests/client', () => {
    for (const file of [
      'app-local/client/components/pending-button.tsx',
      'app-local/client/lib/probe.ts',
      'app-local/client/hooks/use-probe.ts',
    ]) {
      const single = runPlan([file]);
      expect(single.riskGroups, `${file} 命中组：${single.riskGroups.join(',')}`).toEqual([
        'client-shared',
      ]);
    }
    const plan = runPlan([
      'app-local/client/components/pending-button.tsx',
      'app-local/client/lib/probe.ts',
      'app-local/client/hooks/use-probe.ts',
    ]);
    expect(plan.riskGroups, `命中组：${plan.riskGroups.join(',')}`).toEqual(['client-shared']);
    expect(plan.tests).toContain('tests/client/data-table.test.tsx');
    expect(plan.tests.every((test) => test.startsWith('tests/client/')), `前五条测试：${plan.tests.slice(0, 5).join(', ')}`).toBe(
      true,
    );
    expect(plan.testCount, `tests/client 全量应远大于 100：${plan.testCount}`).toBeGreaterThan(100);
  });

  it('money-stock：财务 / 库存 / 过账 / 回写路径触发模拟与财务库存测试', () => {
    for (const file of [
      'app-local/server/providers/finance.ts',
      'app-local/server/providers/finance-writeback.ts',
      'app-local/server/providers/inventory.ts',
      'app-local/server/providers/order-progress.ts',
      'app-local/server/providers/returns.ts',
      'app-local/server/providers/production-materials.ts',
      'app-local/server/routes/reconciliation.ts',
    ]) {
      const plan = runPlan([file]);
      expect(plan.riskGroups, `${file} 命中组：${plan.riskGroups.join(',')}`).toContain(
        'money-stock',
      );
    }
    const finance = runPlan(['app-local/server/providers/finance.ts']);
    expect(finance.tests).toContain('tests/server/finance-api.test.ts');
    expect(finance.tests).toContain('tests/server/simulations/sim-s20003-sales-issue-stock.test.ts');
    expect(finance.tests.every((test) => test.startsWith('tests/server/')), `前五条测试：${finance.tests.slice(0, 5).join(', ')}`).toBe(
      true,
    );
  });

  it('普通页面改动不命中风险组', () => {
    const plan = runPlan(['app-local/client/pages/orders/order-detail.tsx']);
    expect(plan.riskGroups, `命中组：${plan.riskGroups.join(',')}`).toEqual([]);
    expect(plan.tests).toEqual([]);
  });
});

describe('闸门瘦身 gate.sh pr 档与判据字段', () => {
  it('pr 档：fast 的选测与固定守门 + tests/project 全量 + 风险组，且不占重锁', () => {
    const start = gateSource.indexOf('if [ "$STAGE" = "pr" ]');
    expect(start, 'gate.sh 里找不到 pr 档分支').toBeGreaterThan(-1);
    const end = gateSource.indexOf('# 重阶段从这里开始排队', start);
    expect(end, 'pr 档必须在重阶段抢锁之前早退').toBeGreaterThan(start);
    const prBlock = gateSource.slice(start, end);
    for (const needle of [
      'select-tests.mjs',
      '--profile pr',
      'pr-plan.mjs',
      'read_pr_selection tests',
      'tests/project',
      'tests/project/frontend-style-guard.test.ts',
      'tests/project/frontend-layout-gates.test.ts',
      'tests/project/pinned-source-registry.test.ts',
      'tests/project/handoff-freshness.test.ts',
      'pnpm exec vitest run',
      '--maxWorkers="$GATE_VITEST_WORKERS"',
    ]) {
      expect(prBlock, `pr 档缺少「${needle}」`).toContain(needle);
    }
    expect(prBlock.includes('acquire_heavy_lock'), 'pr 档不占重锁').toBe(false);
    const lockCall = gateSource.indexOf('\n  acquire_heavy_lock\n', end);
    expect(
      lockCall,
      '重锁调用必须在 pr 档早退之后，并在 stage_takes_heavy_lock 的 guard 里',
    ).toBeGreaterThan(end);
  });

  it('gate.sh 用法注释里有 pr 档', () => {
    expect(gateSource).toContain('gate.sh pr');
  });

  it('verdict.mjs 认得 pr 档并写出 profile / 选测 / 风险组字段', () => {
    const dir = tempDir('r148-verdict-');
    const selectionFile = path.join(dir, 'selected-tests.json');
    writeFileSync(
      selectionFile,
      `${JSON.stringify(
        {
          changed: ['app-local/client/components/pending-button.tsx'],
          tests: ['tests/client/data-table.test.tsx', 'tests/client/a.test.tsx'],
          count: 2,
        },
        null,
        2,
      )}\n`,
    );
    const reportFile = path.join(dir, 'vitest.json');
    writeFileSync(
      reportFile,
      `${JSON.stringify(
        {
          testResults: [
            {
              name: '/repo/app-local/tests/client/data-table.test.tsx',
              assertionResults: [{}, {}],
            },
            {
              name: '/repo/app-local/tests/client/a.test.tsx',
              assertionResults: [{}, {}, {}],
            },
            {
              name: '/repo/app-local/tests/client/not-selected.test.tsx',
              assertionResults: [{}, {}, {}, {}, {}],
            },
          ],
        },
        null,
        2,
      )}\n`,
    );
    const out = path.join(dir, 'verdict.json');
    const result = spawnSync(
      process.execPath,
      [
        verdictScript,
        '--stage', 'pr',
        '--profile', 'pr',
        '--selection', selectionFile,
        '--test-report', reportFile,
        '--risk-groups', 'client-shared,money-stock',
        '--out', out,
        '--result', 'lint=passed:1',
        '--result', 'component-check=passed:1',
        '--result', 'test=passed:1',
      ],
      { encoding: 'utf8' },
    );
    expect(result.status, `verdict 退出 ${result.status}：${result.stdout}${result.stderr}`).toBe(0);
    const verdict = JSON.parse(readFileSync(out, 'utf8')) as {
      stage: string;
      profile: string;
      changedFiles: string[];
      selectedFiles: string[];
      selectedTests: number;
      riskGroups: string[];
      stages: Array<{ name: string; status: string }>;
    };
    expect(verdict.stage).toBe('pr');
    expect(verdict.profile).toBe('pr');
    expect(verdict.changedFiles).toEqual(['app-local/client/components/pending-button.tsx']);
    expect(verdict.selectedFiles).toEqual([
      'tests/client/data-table.test.tsx',
      'tests/client/a.test.tsx',
    ]);
    expect(verdict.selectedTests).toBe(5);
    expect(verdict.riskGroups).toEqual(['client-shared', 'money-stock']);
    expect(verdict.stages.find((stage) => stage.name === 'test')?.status).toBe('passed');

    const missingOut = path.join(dir, 'verdict-missing-report.json');
    const missing = spawnSync(
      process.execPath,
      [
        verdictScript,
        '--stage', 'pr',
        '--profile', 'pr',
        '--selection', selectionFile,
        '--test-report', path.join(dir, 'missing-vitest.json'),
        '--out', missingOut,
        '--result', 'lint=passed:1',
        '--result', 'component-check=passed:1',
        '--result', 'test=passed:1',
      ],
      { encoding: 'utf8' },
    );
    expect(missing.status, `verdict 退出 ${missing.status}：${missing.stdout}${missing.stderr}`).toBe(0);
    const missingVerdict = JSON.parse(readFileSync(missingOut, 'utf8')) as {
      selectedTests: number;
    };
    expect(missingVerdict.selectedTests).toBe(-1);
  });

  it('纯文档改动进入判据时 selectedTests=0、selectedFiles=[]', () => {
    const dir = tempDir('r148-verdict-docs-');
    const selectionFile = path.join(dir, 'selected-tests.json');
    writeFileSync(
      selectionFile,
      `${JSON.stringify({ changed: ['app-local/note.md'], tests: [], count: 0 }, null, 2)}\n`,
    );
    const out = path.join(dir, 'verdict.json');
    const result = spawnSync(
      process.execPath,
      [
        verdictScript,
        '--stage', 'fast',
        '--profile', 'fast',
        '--selection', selectionFile,
        '--out', out,
        '--result', 'lint=passed:1',
        '--result', 'component-check=passed:1',
        '--result', 'test=passed:1',
      ],
      { encoding: 'utf8' },
    );
    expect(result.status, `verdict 退出 ${result.status}：${result.stdout}${result.stderr}`).toBe(0);
    const verdict = JSON.parse(readFileSync(out, 'utf8')) as {
      profile: string;
      selectedFiles: string[];
      selectedTests: number;
      riskGroups: string[];
    };
    expect(verdict.profile).toBe('fast');
    expect(verdict.selectedFiles).toEqual([]);
    expect(verdict.selectedTests).toBe(0);
    expect(verdict.riskGroups).toEqual([]);
  });
});
