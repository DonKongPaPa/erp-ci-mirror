// @vitest-environment node
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  globSync,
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
 * R-084 验收 1～5。全部用临时仓库做夹具：自己的提交历史、自己的映射表、自己的测试文件，
 * 不读真仓库的提交，也不改真仓库的工作区。
 */
const repoRoot = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');
const selector = path.join(repoRoot, 'scripts', 'ci', 'select-tests.mjs');
const realNodeModules = path.join(repoRoot, 'app-local', 'node_modules');
// D-117 回归用真仓库的映射表：夹具仓库自带真实的规则与固定组，断言改这些路径时选得到。
const realMapping = JSON.parse(
  readFileSync(path.join(repoRoot, 'scripts', 'ci', 'test-modules.json'), 'utf8'),
);
const realRegistry = JSON.parse(
  readFileSync(
    path.join(repoRoot, 'scripts', 'ci', 'source-test-registry.json'),
    'utf8',
  ),
);
// 镜像导出时有意排除的登记测试（为什么不在镜像里、主仓库里怎么守，见
// source-test-registry.json 的 mirrorAbsentTests 与 ci-mirror.test.ts）。
// 镜像里只有这些登记测试会缺文件；别的登记测试缺文件仍判红，不许悄悄跳过。
const mirrorAbsent = new Set<string>(
  Object.keys(realRegistry.mirrorAbsentTests ?? {}),
);

let temporary: string | undefined;
afterEach(() => {
  if (temporary) rmSync(temporary, { recursive: true, force: true });
  temporary = undefined;
});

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

const MAPPING = {
  version: 1,
  preciseLimit: 40,
  stemSuffixes: ['resources', 'schemas', 'provider', 'providers'],
  docOnlyPatterns: [
    '*.md',
    'app-local/**/*.md',
    'wiki/**',
    'HANDOFF/**/*.md',
    'HANDOFF/tasks/feature-registry.json',
    'HANDOFF/tasks/tendencies-dimension-map.json',
    'raw/**',
    '.agents/**',
    'docs/**',
  ],
  testRoots: ['tests/server', 'tests/client', 'tests/database', 'tests/cli', 'tests/project'],
  testFilePattern: 'app-local/tests/**/*.test.{ts,tsx}',
  stopwords: ['index', 'providers', 'resources', 'src', 'app', 'local', 'tests', 'test'],
  fixedGroups: {
    sharedRegistry: ['tests/server/app-server.test.ts'],
    locale: [
      'tests/client/app-locale-coverage.test.ts',
      'tests/client/layout-i18n.test.tsx',
      'tests/client/auth-i18n.test.tsx',
      'tests/server/approval-failure-copy.test.ts',
    ],
    confirmationsList: ['tests/project/confirmations-list-valid.test.ts'],
  },
  rules: [
    {
      id: 'sharedRegistry',
      paths: ['app-local/server/providers/index.ts'],
      group: 'sharedRegistry',
    },
    {
      id: 'locale',
      paths: ['app-local/client/locales/**', 'app-local/server/locales/**'],
      group: 'locale',
    },
    {
      id: 'serverModule',
      paths: ['app-local/server/**'],
      derive: 'moduleTokens',
      searchRoots: ['tests/server', 'tests/client', 'tests/database', 'tests/cli'],
    },
    {
      id: 'clientArea',
      paths: ['app-local/client/**'],
      derive: 'moduleTokens',
      searchRoots: ['tests/client'],
    },
    {
      id: 'testFile',
      paths: ['app-local/tests/**'],
      derive: 'moduleTokens',
      searchRoots: ['tests/server', 'tests/client', 'tests/database', 'tests/cli', 'tests/project'],
    },
    {
      id: 'confirmationsList',
      paths: ['HANDOFF/tasks/confirmations.json'],
      group: 'confirmationsList',
    },
    {
      id: 'dependencyManifest',
      paths: ['app-local/package.json', 'app-local/pnpm-lock.yaml'],
      allTests: true,
    },
  ],
};

// S2：显式「源文件 → 测试」登记表；临时仓库自带一份，不读真仓库的表。
const REGISTRY = {
  version: 1,
  note: 'S2 回放夹具',
  entries: [
    {
      id: 'pageTitles',
      sources: ['app-local/client/routes.ts'],
      tests: ['tests/client/page-titles-guard.test.ts'],
    },
    {
      id: 'sharedRegistry',
      sources: ['app-local/server/providers/index.ts'],
      tests: ['tests/server/app-server.test.ts'],
    },
  ],
};

function makeRepo(
  mapping: unknown = MAPPING,
  registry: unknown = REGISTRY,
): { root: string; base: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'r084-select-'));
  temporary = root;
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['config', 'user.email', 'r084@agents.invalid']);
  git(root, ['config', 'user.name', 'r084']);
  git(root, ['config', 'commit.gpgsign', 'false']);
  write(root, 'app-local/README.md', '# fixture\n');
  symlinkSync(realNodeModules, path.join(root, 'app-local', 'node_modules'), 'dir');
  write(
    root,
    'app-local/vitest.config.mts',
    [
      "import { defineConfig } from 'vitest/config';",
      'export default defineConfig({',
      "  test: { root: new URL('.', import.meta.url).pathname, include: ['tests/**/*.test.ts'], passWithNoTests: true },",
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

function testFile(root: string, name: string, importPath?: string): string {
  const relative = `app-local/tests/${name}`;
  const imports = importPath
    ? `import * as source from '${importPath}';\n`
    : 'const source = 1;\n';
  write(
    root,
    relative,
    `${imports}import { expect, it } from 'vitest';\nit('fixture', () => { expect(source).toBeTruthy(); });\n`,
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

describe('R-084 快速档选测试', () => {
  it('验收 1：同一份改动提交前后选中的文件集合相同', () => {
    const { root, base } = makeRepo();
    write(root, 'app-local/src/foo.ts', 'export const value = 1;\n');
    const a = testFile(root, 'server/a.test.ts', '../../src/foo');
    const b = testFile(root, 'client/b.test.ts', '../../src/foo');
    const c = testFile(root, 'server/c.test.ts', '../../src/foo');
    git(root, ['add', '-A']);

    const before = runSelector(root, ['--base', base]);
    expect(before.status, `${before.output}`).toBe(0);
    expect(before.selection.mode, `${before.output}`).toBe('precise');
    expect([...before.selection.tests].sort(), `${before.output}`).toEqual([a, b, c].sort());

    git(root, ['commit', '-qm', '改动已提交']);
    const after = runSelector(root, ['--base', base]);
    expect(after.status, `${after.output}`).toBe(0);
    expect([...after.selection.tests].sort(), `${after.output}`).toEqual(
      [...before.selection.tests].sort(),
    );
  });

  it('验收 2：依赖集合小的时候只选被引用到的三个文件', () => {
    const { root, base } = makeRepo();
    write(root, 'app-local/src/only-three.ts', 'export const value = 7;\n');
    const chosen = [
      testFile(root, 'server/one.test.ts', '../../src/only-three'),
      testFile(root, 'client/two.test.ts', '../../src/only-three'),
      testFile(root, 'database/three.test.ts', '../../src/only-three'),
    ];
    git(root, ['add', '-A']);

    const result = runSelector(root, ['--base', base]);
    expect(result.status, `${result.output}`).toBe(0);
    expect(result.selection.mode, `${result.output}`).toBe('precise');
    expect([...result.selection.tests].sort(), `${result.output}`).toEqual(chosen.sort());
    expect(result.selection.count, `${result.output}`).toBe(3);
  });

  it('验收 3：依赖集合超过上限时回落到映射的清单组，并打印提示', () => {
    const { root } = makeRepo();
    write(root, 'app-local/server/providers/index.ts', 'export const registry = 1;\n');
    write(root, 'app-local/tests/server/app-server.test.ts', "import { expect, it } from 'vitest';\nit('app', () => expect(1).toBe(1));\n");
    for (let i = 0; i < 45; i += 1) {
      testFile(root, `client/generated-${i}.test.ts`, '../../server/providers/index');
    }
    git(root, ['add', '-A']);
    git(root, ['commit', '-qm', '大量依赖 shared registry 的测试']);
    const base = git(root, ['rev-parse', 'HEAD']);
    write(root, 'app-local/server/providers/index.ts', 'export const registry = 2;\n');
    git(root, ['add', '-A']);

    const result = runSelector(root, ['--base', base]);
    expect(result.status, `${result.output}`).toBe(0);
    expect(result.selection.mode, `${result.output}`).toBe('mapping');
    expect(result.output).toContain('依赖集合过大，已回落到模块映射');
    expect(result.selection.tests, `${result.output}`).toEqual(['tests/server/app-server.test.ts']);
    expect(result.selection.tests, `${result.output}`).not.toContain('tests/client/generated-0.test.ts');
  });

  it('验收 4：映射外的源文件判红并指出文件，纯文档改动照常通过', () => {
    const { root, base } = makeRepo();
    write(root, 'app-local/build/custom/alpha.ts', 'export const alpha = 1;\n');
    const red = runSelector(root, ['--base', base]);
    expect(red.status, `${red.output}`).not.toBe(0);
    expect(red.output).toContain('GATE_UNMAPPED_CHANGE');
    expect(red.output).toContain('app-local/build/custom/alpha.ts');

    rmSync(path.join(root, 'app-local', 'build'), { recursive: true, force: true });
    write(root, 'app-local/README.md', '# 文档改动\n');
    const green = runSelector(root, ['--base', base]);
    expect(green.status, `${green.output}`).toBe(0);
    expect(green.selection.mode, `${green.output}`).toBe('doc-only');
    expect(green.selection.tests, `${green.output}`).toEqual([]);
  });

  it('验收 5：lint 清单只含改动的 JS/TS，闸门 fast 档按清单限定 lint 范围', () => {
    const { root } = makeRepo();
    // S1 之后零选判红：给两个源文件各留一条名字派生的测试，让改动仍能正常选到东西。
    // 测试夹具先提交，lint 清单才只含本幕真正改的两个源文件。
    testFile(root, 'server/touched.test.ts');
    testFile(root, 'client/touched.test.tsx');
    const base = commitAll(root);
    write(root, 'app-local/server/touched.ts', 'export const touched = 1;\n');
    write(root, 'app-local/client/touched.tsx', 'export const touched = 2;\n');
    write(root, 'app-local/README.md', '# doc\n');
    const result = runSelector(root, ['--base', base]);
    expect(result.status, `${result.output}`).toBe(0);
    expect([...result.selection.lintFiles].sort(), `${result.output}`).toEqual([
      'client/touched.tsx',
      'server/touched.ts',
    ]);

    const gate = readFileSync(path.join(repoRoot, 'scripts', 'ci', 'gate.sh'), 'utf8');
    const fastBlock = gate.slice(
      gate.indexOf('if [ "$STAGE" = "fast" ]'),
      gate.indexOf('if [ "$STAGE" = "docs" ]'),
    );
    expect(fastBlock, 'fast 档必须读 select-tests 的 lint 清单').toContain('read_selected lintFiles');
    expect(fastBlock, 'fast 档的 lint 只能查选中的文件').toContain('pnpm exec eslint');
    expect(fastBlock, '一个 JS/TS 都没改时要把 lint 从判据计划里摘掉').toContain('skip_stage "lint"');
  });

  it('复核 1：语言包改动只跑固定组，不拿同批改动的模块名放大', () => {
    const { root } = makeRepo();
    for (const name of [
      'client/app-locale-coverage.test.ts',
      'client/layout-i18n.test.tsx',
      'client/auth-i18n.test.tsx',
      'server/approval-failure-copy.test.ts',
      'server/purchase-request-api.test.ts',
      'server/purchase-orders-api.test.ts',
    ]) {
      testFile(root, name);
    }
    const base = commitAll(root);
    write(root, 'app-local/client/locales/en-US.ts', 'export default {};\n');
    write(root, 'app-local/server/purchase-requests.ts', 'export const x = 1;\n');

    const result = runSelector(root, ['--base', base]);
    expect(result.status, `${result.output}`).toBe(0);
    expect([...result.selection.tests].sort(), `${result.output}`).toEqual(
      [
        'tests/client/app-locale-coverage.test.ts',
        'tests/client/layout-i18n.test.tsx',
        'tests/client/auth-i18n.test.tsx',
        'tests/server/approval-failure-copy.test.ts',
        'tests/server/purchase-request-api.test.ts',
      ].sort(),
    );
    expect(
      result.selection.sources['tests/client/app-locale-coverage.test.ts'],
      '语言包自身只能贡献固定组，不能再按其它改动的模块名关联。',
    ).toEqual(['fixed:locale']);
  });

  it('复核 2：purchase-requests 不选中 purchase-orders，iqc-resources 选中 iqc', () => {
    const { root } = makeRepo();
    for (const name of [
      'server/purchase-request-api.test.ts',
      'server/purchase-orders-api.test.ts',
      'server/iqc-api.test.ts',
      'server/iqc-authz.test.ts',
    ]) {
      testFile(root, name);
    }
    const firstBase = commitAll(root);
    write(root, 'app-local/server/purchase-requests.ts', 'export const x = 1;\n');
    const purchase = runSelector(root, ['--base', firstBase]);
    expect(purchase.status, `${purchase.output}`).toBe(0);
    expect(purchase.selection.tests, `${purchase.output}`).toEqual([
      'tests/server/purchase-request-api.test.ts',
    ]);
    expect(purchase.selection.tests, `${purchase.output}`).not.toContain(
      'tests/server/purchase-orders-api.test.ts',
    );

    const secondBase = commitAll(root);
    write(root, 'app-local/server/iqc-resources.ts', 'export const y = 2;\n');
    const iqc = runSelector(root, ['--base', secondBase]);
    expect(iqc.status, `${iqc.output}`).toBe(0);
    expect([...iqc.selection.tests].sort(), `${iqc.output}`).toEqual([
      'tests/server/iqc-api.test.ts',
      'tests/server/iqc-authz.test.ts',
    ]);
  });

  it('复核 3：目录名不参与匹配，只有测试文件名算数', () => {
    const { root } = makeRepo();
    testFile(root, 'client/iqc/unrelated.test.ts');
    testFile(root, 'server/iqc-api.test.ts');
    const base = commitAll(root);
    write(root, 'app-local/server/iqc-resources.ts', 'export const y = 2;\n');

    const result = runSelector(root, ['--base', base]);
    expect(result.status, `${result.output}`).toBe(0);
    expect(result.selection.tests, `${result.output}`).toEqual([
      'tests/server/iqc-api.test.ts',
    ]);
    expect(result.selection.tests, `${result.output}`).not.toContain(
      'tests/client/iqc/unrelated.test.ts',
    );
  });

  it('复核 4：单复数两边归一，单数主干也能选中复数文件名', () => {
    const { root } = makeRepo();
    testFile(root, 'server/orders-authz.test.ts');
    testFile(root, 'server/order-review-api.test.ts');
    testFile(root, 'server/items-upgrade.test.ts');
    const base = commitAll(root);
    write(root, 'app-local/server/order.ts', 'export const z = 3;\n');

    const result = runSelector(root, ['--base', base]);
    expect(result.status, `${result.output}`).toBe(0);
    expect([...result.selection.tests].sort(), `${result.output}`).toEqual([
      'tests/server/order-review-api.test.ts',
      'tests/server/orders-authz.test.ts',
    ]);
  });

  it('R-084 补：依赖清单改动选全量，mapping 模式且没有未登记改动', () => {
    const { root } = makeRepo();
    // package.json 进了每个测试的依赖图；夹具放 45 个测试越过 preciseLimit，
    // 才会真的回落到映射（真仓库的测试量级同样是这个数量级）。
    const names = Array.from({ length: 45 }, (_, i) => `server/pkg-${i}.test.ts`);
    for (const name of names) testFile(root, name);
    const base = commitAll(root);
    const all = names.map((name) => `tests/${name}`).sort();

    write(root, 'app-local/package.json', '{"name":"fixture","dependencies":{}}\n');
    const result = runSelector(root, ['--base', base]);
    expect(result.status, `${result.output}`).toBe(0);
    expect(result.output).not.toContain('GATE_UNMAPPED_CHANGE');
    expect(result.selection.mode, `${result.output}`).toBe('mapping');
    expect([...result.selection.tests].sort(), `${result.output}`).toEqual(all);
    expect(result.selection.count, `${result.output}`).toBe(all.length);
    for (const test of all) {
      expect(result.selection.sources[test], `${result.output}`).toContain('all:dependencyManifest');
    }
  });

  it('R-084 补：锁文件改动同样选全量', () => {
    const { root } = makeRepo();
    const names = ['server/delta.test.ts', 'client/epsilon.test.ts'];
    for (const name of names) testFile(root, name);
    const base = commitAll(root);
    const all = names.map((name) => `tests/${name}`).sort();

    write(root, 'app-local/pnpm-lock.yaml', 'lockfileVersion: 9\n');
    const result = runSelector(root, ['--base', base]);
    expect(result.status, `${result.output}`).toBe(0);
    expect(result.output).not.toContain('GATE_UNMAPPED_CHANGE');
    expect(result.selection.mode, `${result.output}`).toBe('mapping');
    expect([...result.selection.tests].sort(), `${result.output}`).toEqual(all);
    expect(result.selection.count, `${result.output}`).toBe(all.length);
    for (const test of all) {
      expect(result.selection.sources[test], `${result.output}`).toContain('all:dependencyManifest');
    }
  });


  it('改 confirmations.json 选中清单守门，别的 HANDOFF JSON 仍是纯文档', () => {
    // 2026-11-29：清单的数据改动被当成纯文档，文档轮只做 json.loads 放行坏条目。
    // 快速档必须按路径映射选中真正校验它的守门测试。
    const { root, base } = makeRepo();
    const guard = testFile(root, 'project/confirmations-list-valid.test.ts');
    write(root, 'HANDOFF/tasks/confirmations.json', '[]\n');
    const result = runSelector(root, ['--base', base]);
    expect(result.status, `${result.output}`).toBe(0);
    expect(result.output, `${result.output}`).not.toContain('GATE_UNMAPPED_CHANGE');
    expect(result.selection.tests, `${result.output}`).toContain(guard);

    // 收窄 HANDOFF 的文档模式不能把其余 JSON 变成未登记改动。
    const docBase = commitAll(root);
    write(root, 'HANDOFF/tasks/feature-registry.json', '{}\n');
    const doc = runSelector(root, ['--base', docBase]);
    expect(doc.status, `${doc.output}`).toBe(0);
    expect(doc.selection.mode, `${doc.output}`).toBe('doc-only');
  });

  it('改动里有中文路径的文档时，不被当成没有规则认得的改动', () => {
    // 2026-11-28：Git 默认把非 ASCII 路径转义成带引号的八进制，带引号的名字匹配不上文档规则，
    // 快速档把改了设计文档的合并请求全拦下了（MES 基础设置那一片第一次撞上）。
    // 精确模式不查未登记的改动，所以配一个没有测试引用的源文件，让选测试回落到模块映射。
    const { root } = makeRepo();
    // 先钉一条名字派生的测试，S1 之后「选中 0 条」不再算通过。
    testFile(root, 'server/orphan-api.test.ts');
    const base = commitAll(root);
    write(root, 'app-local/server/orphan.ts', 'export const orphan = 1;\n');
    // 仓库根下的中文名文档：*.md 是文档规则；不放 wiki/ 这类镜像守门看守的目录（它静态扫描测试源码）。
    write(root, '变更说明.md', '# 说明\n');
    git(root, ['add', '-A']);
    git(root, ['commit', '-qm', '带中文路径的改动']);
    const result = runSelector(root, ['--base', base]);
    expect(result.status, `${result.output}`).toBe(0);
    expect(result.output).not.toContain('GATE_UNMAPPED_CHANGE');
    expect(result.selection.mode, `${result.output}`).toBe('mapping');
  });

  it('S1：规则命中但派生 0 条测试判红，不再塞假测试名', () => {
    const { root, base } = makeRepo();
    // 没有任何测试 import 它；serverModule 规则认得这个路径，但词干派生不出测试。
    write(root, 'app-local/server/orphan.ts', 'export const orphan = 1;\n');
    const result = runSelector(root, ['--base', base]);
    expect(result.status, `${result.output}`).not.toBe(0);
    expect(result.output, `${result.output}`).toContain('GATE_ZERO_SELECTION');
    expect(result.output, `${result.output}`).toContain('app-local/server/orphan.ts');
    expect(result.output, `${result.output}`).not.toContain('__r084_no_tests__');
  });

  it('S1：未命中规则保持现行口径 —— 精确模式放过，映射模式判红', () => {
    const { root, base } = makeRepo();
    // 精确闭包认得它：即便没有规则，现行口径也不在精确模式查未映射，保持不动。
    const chosen = testFile(root, 'server/loose.test.ts', '../../src/loose');
    write(root, 'app-local/src/loose.ts', 'export const loose = 1;\n');
    git(root, ['add', '-A']);
    const precise = runSelector(root, ['--base', base]);
    expect(precise.status, `${precise.output}`).toBe(0);
    expect(precise.selection.mode, `${precise.output}`).toBe('precise');
    expect(precise.selection.tests, `${precise.output}`).toContain(chosen);

    // 提交掉第一幕的夹具，让精确闭包为空，才走「未映射判红」的既有路径。
    const secondBase = commitAll(root);
    write(root, 'app-local/src/unknown.ts', 'export const unknown = 2;\n');
    const mapped = runSelector(root, ['--base', secondBase]);
    expect(mapped.status, `${mapped.output}`).not.toBe(0);
    expect(mapped.output, `${mapped.output}`).toContain('GATE_UNMAPPED_CHANGE');
    expect(mapped.output, `${mapped.output}`).toContain('app-local/src/unknown.ts');
  });

  it('S2：登记表命中的源文件选到登记的测试，不受停止词影响', () => {
    const { root } = makeRepo();
    const guard = testFile(root, 'client/page-titles-guard.test.ts');
    const decoy = testFile(root, 'client/unrelated.test.ts');
    // 先提交测试夹具，避免它们作为未提交改动被精确闭包直接选上。
    const base = commitAll(root);
    write(root, 'app-local/client/routes.ts', 'export const routes = [];\n');
    const result = runSelector(root, ['--base', base]);
    expect(result.status, `${result.output}`).toBe(0);
    expect(result.selection.tests, `${result.output}`).toContain(guard);
    expect(result.selection.tests, `${result.output}`).not.toContain(decoy);
    expect(result.selection.sources[guard], `${result.output}`).toContain('registry:pageTitles');
  });

  it('S2：登记表未命中的改动仍走旧 rules 回退路径', () => {
    const { root, base } = makeRepo();
    const chosen = testFile(root, 'server/iqc-api.test.ts');
    write(root, 'app-local/server/iqc-resources.ts', 'export const iqc = 1;\n');
    const result = runSelector(root, ['--base', base]);
    expect(result.status, `${result.output}`).toBe(0);
    expect(result.selection.tests, `${result.output}`).toEqual([chosen]);
  });

  it('S2：真仓库登记表里的源文件与测试文件都必须存在', () => {
    const registryFile = path.join(
      repoRoot,
      'scripts',
      'ci',
      'source-test-registry.json',
    );
    const registry = JSON.parse(readFileSync(registryFile, 'utf8'));
    expect(registry.entries.length, '登记表不能为空').toBeGreaterThan(0);
    for (const entry of registry.entries) {
      expect(entry.id, `${entry.id} 要有 sources`).toBeTruthy();
      expect(entry.tests.length, `${entry.id} 至少要登记一条测试`).toBeGreaterThan(0);
      for (const source of entry.sources) {
        expect(
          globSync(source, { cwd: repoRoot }).length,
          `${entry.id} 的源文件不存在：${source}`,
        ).toBeGreaterThan(0);
      }
      for (const test of entry.tests) {
        const present = existsSync(path.join(repoRoot, 'app-local', test));
        // 只在文件确实不存在、且登记为「镜像有意不导出」时跳过（完整检出里 present 为真，
        // 照常断言）；主仓库里这些文件的存在由 ci-mirror.test.ts 守。
        if (!present && mirrorAbsent.has(test)) continue;
        expect(
          present,
          `${entry.id} 登记的测试不存在：${test}`,
        ).toBe(true);
      }
    }
  });

  it('S2：demoCoverage 登记让档案类 provider 改动选中演示数据覆盖，名单外不选', () => {
    // #956：BOM 生效区间校验上线后，演示数据建 BOM-03 被拒、主线红；快速闸门当时
    // 没选到 demo-coverage —— 这些 provider 只经 HTTP 端点被演示数据覆盖测试走到，
    // 文件名词元与 demo-coverage 不重合，只能靠显式登记。
    const demoEntry = realRegistry.entries.find(
      (entry: { id: string }) => entry.id === 'demoCoverage',
    );
    expect(demoEntry, '登记表必须保留 demoCoverage 条目').toBeDefined();
    const demoSources: string[] = demoEntry?.sources ?? [];
    expect(demoSources, 'demoCoverage 覆盖六个档案类 provider').toHaveLength(6);
    for (const source of demoSources) {
      expect(
        source.startsWith('app-local/server/providers/'),
        `源文件必须在档案类 provider 目录下：${source}`,
      ).toBe(true);
      expect(existsSync(path.join(repoRoot, source)), `源文件不存在：${source}`).toBe(
        true,
      );
    }
    expect(demoEntry?.tests).toEqual(['tests/project/demo-coverage.test.ts']);

    const { root } = makeRepo(realMapping, {
      version: 1,
      entries: demoEntry === undefined ? [] : [demoEntry],
    });
    const coverage = testFile(root, 'project/demo-coverage.test.ts');
    // 名单外 provider 的诱饵测试：映射模式必须有派生结果，才走正常选测路径。
    const decoy = testFile(root, 'server/employees-api.test.ts');
    let base = commitAll(root);

    for (const changed of [
      'app-local/server/providers/boms.ts',
      'app-local/server/providers/partners.ts',
    ]) {
      write(root, changed, 'export const replayMarker = 1;\n');
      const result = runSelector(root, ['--base', base]);
      expect(result.status, `${result.output}`).toBe(0);
      expect(
        result.selection.tests,
        `${changed} 必须选中 demo-coverage：${result.output}`,
      ).toContain(coverage);
      expect(
        result.selection.sources[coverage],
        `${changed} 的 demo-coverage 必须来自登记：${result.output}`,
      ).toContain('registry:demoCoverage');
      base = commitAll(root);
    }

    write(root, 'app-local/server/providers/employees.ts', 'export const replayMarker = 2;\n');
    const outside = runSelector(root, ['--base', base]);
    expect(outside.status, `${outside.output}`).toBe(0);
    expect(outside.selection.tests, `${outside.output}`).toContain(decoy);
    expect(
      outside.selection.tests,
      `名单外的 provider 不许选中 demo-coverage：${outside.output}`,
    ).not.toContain(coverage);
  });

  it('S2：schemaMermaid 登记让响应结构与数据模型改动选中表结构素材，名单外不选', () => {
    // #965：支出响应加 sourceRequestDocNo，改的是 routes/finance-schemas.ts 与
    // providers/finance.ts；快速闸门按词元只选到财务测试，schema-mermaid 没进选择集，
    // 生成物与钉值（289614 字节）因此陈旧，主线红了两条。
    // 生成器只读两处输入：schema-snapshot.test.ts.snap 与 server/providers/*.ts；
    // 响应结构定义一并登记（这类改动的交界就是「schemas.ts 的键 + provider 的列」）。
    const entry = realRegistry.entries.find(
      (item: { id: string }) => item.id === 'schemaMermaid',
    );
    expect(entry, '登记表必须保留 schemaMermaid 条目').toBeDefined();
    expect(
      entry?.sources,
      'schemaMermaid 只登记响应结构定义与生成器的两处输入',
    ).toEqual([
      'app-local/server/routes/*-schemas.ts',
      'app-local/server/routes/schemas.ts',
      'app-local/tests/database/__snapshots__/schema-snapshot.test.ts.snap',
      'app-local/server/providers/*.ts',
    ]);
    expect(entry?.tests).toEqual(['tests/project/schema-mermaid.test.ts']);

    const { root } = makeRepo(realMapping, {
      version: 1,
      entries: entry === undefined ? [] : [entry],
    });
    const coverage = testFile(root, 'project/schema-mermaid.test.ts');
    // 名单外的诱饵测试：映射模式必须有派生结果，才走正常选测路径。
    const decoy = testFile(root, 'server/employees-api.test.ts');
    let base = commitAll(root);

    for (const changed of [
      'app-local/server/routes/finance-schemas.ts',
      'app-local/server/routes/schemas.ts',
      'app-local/server/providers/finance.ts',
      'app-local/tests/database/__snapshots__/schema-snapshot.test.ts.snap',
    ]) {
      write(root, changed, '// replay\n');
      const result = runSelector(root, ['--base', base]);
      expect(result.status, `${result.output}`).toBe(0);
      expect(
        result.selection.tests,
        `${changed} 必须选中 schema-mermaid：${result.output}`,
      ).toContain(coverage);
      expect(
        result.selection.sources[coverage],
        `${changed} 的 schema-mermaid 必须来自登记：${result.output}`,
      ).toContain('registry:schemaMermaid');
      base = commitAll(root);
    }

    write(root, 'app-local/server/employees.ts', 'export const replayMarker = 2;\n');
    const outside = runSelector(root, ['--base', base]);
    expect(outside.status, `${outside.output}`).toBe(0);
    expect(outside.selection.tests, `${outside.output}`).toContain(decoy);
    expect(
      outside.selection.tests,
      `名单外的源文件不许选中 schema-mermaid：${outside.output}`,
    ).not.toContain(coverage);
  });

  // D-117：2026-12-04 一天 5 条 main 红，都是跨域改动在映射模式下按词元选不到测试。
  // 用真仓库的映射表跑临时夹具：只改一条真实路径，断言固定组里的测试都在选择集里。
  const d117Cases = [
    {
      changed: 'app-local/server/operation-log-registry.ts',
      expected: [
        'tests/server/operation-logs-api.test.ts',
        'tests/server/operation-logs-authz.test.ts',
        'tests/server/operation-logs-convert-dual.test.ts',
        'tests/server/operation-logs-convert-trace-gaps.test.ts',
        'tests/server/operation-logs-doc-types.test.ts',
        'tests/server/operation-logs-fallback.test.ts',
        'tests/server/operation-logs-finance.test.ts',
        'tests/server/operation-logs-guard.test.ts',
        'tests/server/operation-logs-hr.test.ts',
        'tests/server/operation-logs-master-data.test.ts',
        'tests/server/operation-logs-orders.test.ts',
        'tests/server/operation-logs-production-docs.test.ts',
        'tests/server/operation-logs-quality-mes.test.ts',
        'tests/server/operation-logs-read-closing.test.ts',
        'tests/server/operation-logs-requests.test.ts',
        'tests/server/operation-logs-stock.test.ts',
        'tests/server/operation-logs-upgrade.test.ts',
        'tests/server/operation-logs-void-reason-finance.test.ts',
        'tests/server/operation-logs-void-reason-production.test.ts',
      ],
    },
    {
      changed: 'app-local/client/pages/orders/order-form-page.tsx',
      expected: [
        'tests/client/input-batch4-autofill.test.tsx',
        'tests/client/item-id-prefill.test.tsx',
        'tests/client/orders-pages.test.tsx',
      ],
    },
    {
      changed: 'app-local/client/pages/orders/lines-editor.tsx',
      expected: [
        'tests/client/input-batch4-autofill.test.tsx',
        'tests/client/item-id-prefill.test.tsx',
        'tests/client/orders-pages.test.tsx',
      ],
    },
    {
      changed: 'app-local/client/lib/business-navigation.ts',
      expected: ['tests/client/navigation-icons.test.tsx'],
    },
    {
      changed: 'app-local/client/lib/page-icons.ts',
      expected: ['tests/client/navigation-icons.test.tsx'],
    },
    {
      changed: 'app-local/server/providers/orders.ts',
      expected: ['tests/server/reports-second-batch.test.ts'],
    },
    {
      changed: 'app-local/server/routes/orders-routes.ts',
      expected: ['tests/server/reports-second-batch.test.ts'],
    },
  ];

  for (const { changed, expected } of d117Cases) {
    it(`D-117：改 ${changed} 时映射模式选中受影响的测试`, () => {
      const { root } = makeRepo(realMapping);
      for (const test of expected) testFile(root, test.slice('tests/'.length));
      const base = commitAll(root);
      write(root, changed, 'export const d117Marker = 1;\n');

      const result = runSelector(root, ['--base', base]);
      expect(result.status, `${result.output}`).toBe(0);
      expect(result.selection.mode, `${result.output}`).toBe('mapping');
      for (const test of expected) {
        expect(result.selection.tests, `${result.output}`).toContain(test);
      }
    });
  }

  it('D-117：固定组登记的测试文件都真实存在', () => {
    for (const group of ['ordersPages', 'clientLib', 'orderServer']) {
      for (const test of realMapping.fixedGroups[group] as string[]) {
        const present = existsSync(path.join(repoRoot, 'app-local', test));
        // 同 S2：仅「文件不存在且登记为镜像有意不导出」时跳过；主仓库由 ci-mirror.test.ts 守。
        if (!present && mirrorAbsent.has(test)) continue;
        expect(
          present,
          `${group} 登记的测试不存在：${test}`,
        ).toBe(true);
      }
    }
    const operationLogs = (realMapping.fixedGroups.sharedRegistry as string[]).filter(
      (test) => test.includes('operation-logs-'),
    );
    expect(operationLogs.length, 'sharedRegistry 必须登记 operation-logs 全量').toBe(19);
    for (const test of operationLogs) {
      expect(
        existsSync(path.join(repoRoot, 'app-local', test)),
        `sharedRegistry 登记的测试不存在：${test}`,
      ).toBe(true);
    }
  });
});
