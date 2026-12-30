#!/usr/bin/env node
// R-084 快速档的选测试器。只产出「跑哪些测试文件」，不跑测试。
//
// 用法：
//   node scripts/ci/select-tests.mjs --root <仓库根> [--base <基准>] [--out <json>]
//   node scripts/ci/select-tests.mjs --root <仓库根> --dry-run <base> <head>
//
// 普通模式：改动集 = git diff --name-only <base>...HEAD + 暂存的 + 未暂存/未跟踪的。
//   base 默认取与 origin/main 的合并基点，取不到就退回 HEAD（提交前后选同一份改动）。
// --dry-run：改动集只取 <base>...<head>，刻意不看工作区，供回放合并提交用。
//
// 先精确后粗：用 vitest 的 related 依赖闭包（本机 4.1.12 没有「related 只列文件」的开关，
// 改走同一份 filterTestsBySource 代码路径的 `vitest list --changed/related --filesOnly --json`）。
// 闭包超过 preciseLimit（默认 40）就回落到 scripts/ci/test-modules.json 的模块映射。
// 映射模式下遇到没有任何规则认得的非文档改动 → GATE_UNMAPPED_CHANGE 并非零退出，不许假绿。
// S2：scripts/ci/source-test-registry.json 是显式「源文件 → 测试」登记，命中的测试与原选法取并集。
// S1：命中规则/登记但派生 0 条测试 → GATE_ZERO_SELECTION 并非零退出，不再塞假测试名放过。
// 未映射判红保持现行口径：只在回落到映射时检查，精确模式不查。

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '../..');

function usage(message) {
  if (message) console.error(`[select-tests] ${message}`);
  console.error(
    '用法：select-tests.mjs --root <仓库根> [--profile fast|pr|unit] [--base <基准>] [--out <json>] | --root <仓库根> --dry-run <base> <head>',
  );
  process.exit(2);
}

function parseArgs(argv) {
  const options = { root: DEFAULT_ROOT, base: null, out: null, dryRun: null, profile: 'fast' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root') options.root = argv[++i];
    else if (arg === '--base') options.base = argv[++i];
    else if (arg === '--out') options.out = argv[++i];
    else if (arg === '--profile') options.profile = argv[++i];
    else if (arg === '--dry-run') options.dryRun = [argv[++i], argv[++i]];
    else if (arg === '-h' || arg === '--help') usage();
    else usage(`未知参数：${arg}`);
  }
  for (const value of [
    options.root,
    options.base,
    options.out,
    options.profile,
    ...(options.dryRun ?? []),
  ]) {
    if (value === undefined || value === '') usage('参数缺少取值');
  }
  if (!['fast', 'pr', 'unit'].includes(options.profile)) {
    usage(`不认识的 profile：${options.profile}`);
  }
  options.root = path.resolve(options.root);
  return options;
}

function git(root, args, { optional = false } = {}) {
  // 非 ASCII 路径：Git 默认输出成带引号的八进制转义，带引号的名字匹配不上任何规则。
  const result = spawnSync('git', ['-C', root, '-c', 'core.quotepath=off', ...args], {
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    if (optional) return null;
    throw new Error(
      `git ${args.join(' ')} 失败：${(result.stderr ?? '').trim()}`,
    );
  }
  return (result.stdout ?? '').trim();
}

function splitLines(value) {
  return value.split('\n').map((line) => line.trim()).filter(Boolean);
}

function globToRegExp(glob) {
  let out = '^';
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i];
    if (char === '{') {
      const end = glob.indexOf('}', i);
      if (end > i) {
        out += `(?:${glob.slice(i + 1, end).split(',').map(escapeRegex).join('|')})`;
        i = end;
        continue;
      }
    }
    if (char === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (char === '?') {
      out += '[^/]';
    } else {
      out += escapeRegex(char);
    }
  }
  return new RegExp(`${out}$`, 'u');
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/u, '\\$&');
}

function matchesAny(file, patterns) {
  return (patterns ?? []).some((pattern) => globToRegExp(pattern).test(file));
}

function sharedRiskGroupFor(file, table) {
  for (const rule of table.sharedRiskGroupRules ?? []) {
    if (matchesAny(file, rule.paths)) return rule.group ?? 'client-shared';
  }
  return 'client-shared';
}

function isDoc(file, table) {
  return matchesAny(file, table.docOnlyPatterns);
}

/** 测试文件（改动文件里的测试也是测试，不是「源文件」）。 */
function isTestFile(file) {
  return /\.(?:test|spec)\.(?:ts|tsx)$/u.test(file);
}

/** 读取 app-local/package.json 的 imports 映射（#components/* 等）。 */
function packageImportMap(root) {
  try {
    const pkg = JSON.parse(
      readFileSync(path.join(root, 'app-local', 'package.json'), 'utf8'),
    );
    return pkg.imports ?? {};
  } catch {
    return {};
  }
}

const MODULE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];

/** 把一个 import 说明符解析到仓库内的真实文件；解析不到（外部包等）返回 null。 */
function resolveModuleFile(fromFile, spec, root, importMap) {
  let target = null;
  if (spec.startsWith('.')) {
    target = path.resolve(path.dirname(fromFile), spec);
  } else if (spec.startsWith('#')) {
    let mapped = importMap[spec];
    if (typeof mapped !== 'string') {
      for (const [key, value] of Object.entries(importMap)) {
        if (key.endsWith('/*') && spec.startsWith(key.slice(0, -1))) {
          if (typeof value === 'string') {
            mapped = value.replace('*', spec.slice(key.length - 1));
          }
          break;
        }
      }
    }
    if (typeof mapped === 'string') {
      target = path.resolve(root, 'app-local', mapped);
    }
  }
  if (!target) return null;
  const isFile = (candidate) => {
    try {
      return existsSync(candidate) && statSync(candidate).isFile();
    } catch {
      return false;
    }
  };
  if (isFile(target)) return target;
  const stem = target.replace(/\.[^.\/]+$/u, '');
  for (const ext of MODULE_EXTENSIONS) {
    if (/\.(?:js|jsx|mjs|cjs)$/u.test(target)) {
      const candidate = `${stem}${ext}`;
      if (isFile(candidate)) return candidate;
    }
  }
  for (const ext of MODULE_EXTENSIONS) {
    const candidate = `${target}${ext}`;
    if (isFile(candidate)) return candidate;
  }
  for (const ext of MODULE_EXTENSIONS) {
    const candidate = path.join(target, `index${ext}`);
    if (isFile(candidate)) return candidate;
  }
  return null;
}

const IMPORT_PATTERN =
  /(?:from\s*|import\s*\(\s*|import\s*|require\s*\(\s*)['"]([^'"]+)['"]/gu;

/** 一个文件的仓库内 import 集合（缓存；解析不到的说明符忽略）。 */
function sourceImports(file, cache, root, importMap) {
  if (cache.has(file)) return cache.get(file);
  const found = new Set();
  let content = '';
  try {
    content = readFileSync(file, 'utf8');
  } catch {
    cache.set(file, found);
    return found;
  }
  for (const match of content.matchAll(IMPORT_PATTERN)) {
    const resolved = resolveModuleFile(file, match[1], root, importMap);
    if (resolved) found.add(resolved);
  }
  cache.set(file, found);
  return found;
}

/**
 * 选中的测试直接或经仓库内模块 import 链能到达哪些改动源文件。
 * 用来回答「这个源文件有没有被选中的测试覆盖」，不改变选中的测试集合。
 */
function testsReachingTargets(root, testFiles, targets) {
  const targetSet = new Set(
    targets.map((file) => path.resolve(root, file)),
  );
  const covered = new Set();
  if (targetSet.size === 0) return covered;
  const importMap = packageImportMap(root);
  const cache = new Map();
  const toPosix = (absolute) => path.relative(root, absolute).split(path.sep).join('/');
  for (const test of testFiles) {
    const stack = [path.resolve(root, 'app-local', test)];
    const seen = new Set();
    while (stack.length > 0) {
      const current = stack.pop();
      if (seen.has(current)) continue;
      seen.add(current);
      if (targetSet.has(current)) covered.add(toPosix(current));
      for (const next of sourceImports(current, cache, root, importMap)) {
        stack.push(next);
      }
    }
  }
  return covered;
}

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

function listTests(root, table) {
  const files = (table.testRoots ?? []).flatMap((testRoot) =>
    walk(path.join(root, 'app-local', testRoot)),
  );
  return [...new Set(files.map((file) => toPosix(path.relative(path.join(root, 'app-local'), file))))]
    .filter((file) => /\.(?:test|spec)\.(?:ts|tsx)$/u.test(file))
    .sort();
}

function toPosix(value) {
  return value.split(path.sep).join('/');
}

/** 单复数归一：长度大于 3 的词才去词尾 s（orders → order，iqc 仍是 iqc）。 */
function singular(word) {
  return word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word;
}

/**
 * 「主干」：文件名去扩展名，再去掉 -resources / -schemas / -provider(s) 后缀；
 * 按 - _ . 拆词，纯数字段（迁移日期）不计，两边都做单复数归一并过停止词。
 */
function stemWords(name, table) {
  const suffixes = table.stemSuffixes ?? ['resources', 'schemas', 'provider', 'providers'];
  // 停止词也要单复数归一：否则 pages → page 会逃过 "pages" 这道停用词。
  const stopwords = new Set(
    (table.stopwords ?? []).map((word) => singular(word.toLowerCase())),
  );
  let stem = name;
  for (const suffix of suffixes) {
    const marker = `-${suffix}`;
    if (stem.endsWith(marker)) {
      stem = stem.slice(0, -marker.length);
      break;
    }
  }
  return [
    ...new Set(
      stem
        .split(/[-_.]/u)
        .filter((word) => word && !/^\d+$/u.test(word) && !suffixes.includes(word))
        .map((word) => singular(word.toLowerCase()))
        .filter((word) => word.length >= 2 && !stopwords.has(word)),
    ),
  ];
}

function stemForFile(file, table) {
  const basename = file.split('/').pop() ?? '';
  return stemWords(basename.replace(/\.[^.]+$/u, ''), table);
}

function stemForArea(file, table) {
  const marker = '/client/';
  const index = file.indexOf(marker);
  const rest = index < 0 ? '' : file.slice(index + marker.length);
  const [first = ''] = rest.split('/');
  const area = first.replace(/\.[^.]+$/u, '');
  return area && area !== 'client' ? stemWords(area, table) : [];
}

/**
 * 一个测试被选中，当且仅当它的「文件名」（目录不参与）以整词形式含有主干的全部词。
 */
function matchesStem(stem, test, table) {
  if (stem.length === 0) return false;
  const basename = test.split('/').pop() ?? '';
  const name = basename
    .replace(/\.(?:test|spec)\.[^.]+$/u, '')
    .replace(/\.[^.]+$/u, '');
  const words = new Set(stemWords(name, table));
  return stem.every((word) => words.has(word));
}

/**
 * 精确集合：把改动文件作为 vitest 的 related 源，列出依赖闭包命中的测试文件。
 * 这里只产出文件清单，不执行任何测试用例。
 */
function preciseTests(root, changed) {
  const app = path.join(root, 'app-local');
  const configName = [
    'vitest.config.mts',
    'vitest.config.ts',
    'vitest.config.mjs',
    'vitest.config.js',
  ].find((name) => existsSync(path.join(app, name)));
  if (!configName) {
    throw new Error('app-local 下找不到 vitest.config，无法取精确测试集合');
  }
  if (!existsSync(path.join(app, 'node_modules', 'vitest', 'vitest.mjs'))) {
    throw new Error('app-local/node_modules/vitest 不存在，先装依赖');
  }

  const temp = mkdtempSync(path.join(tmpdir(), 'r084-select-'));
  try {
    const configFile = path.join(temp, 'related.config.mjs');
    const related = changed.map((file) => path.resolve(root, file));
    // 用普通绝对路径 import（不是 file:// URL），Vite 才会把真仓库配置当本地配置打包。
    const basePath = path.join(app, configName);
    writeFileSync(
      configFile,
      [
        `import base from ${JSON.stringify(basePath)};`,
        `const related = ${JSON.stringify(related)};`,
        `export default { ...base, test: { ...base.test, root: ${JSON.stringify(app)}, related, changed: false } };`,
        '',
      ].join('\n'),
    );
    // 直接跑 vitest.mjs，不经 pnpm exec：临时夹具仓库没有 lockfile，pnpm exec 会试图安装。
    // 临时配置必须用普通绝对路径 import 真仓库配置（file:// URL 会让 Vite 当成外部模块，
    // 里面对 tests/setup/test-db-env 的相对 import 解析失败）。
    const result = spawnSync(
      process.execPath,
      [path.join(app, 'node_modules', 'vitest', 'vitest.mjs'), 'list', '--config', configFile, '--filesOnly', '--json'],
      { cwd: app, encoding: 'utf8' },
    );
    if (result.status !== 0) {
      throw new Error(
        `vitest list 取依赖集合失败（exit ${result.status}）：${`${result.stderr || ''}${result.stdout || ''}`.trim()}`,
      );
    }
    const files = JSON.parse(result.stdout ?? '[]');
    if (!Array.isArray(files)) throw new Error('vitest list 的输出不是数组');
    return files.map((entry) => toPosix(path.relative(app, entry.file)));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/** 模块映射：规则按 JSON 里的顺序取第一条命中的（共享登记文件只跑固定清单组）。 */
function mappedTests(root, changed, table, allTests) {
  const tests = new Set();
  const unmapped = [];
  const matchedFiles = [];
  const sources = {};
  const contributions = [];
  const add = (test, file, ruleId, kind) => {
    if (!allTests.includes(test)) return;
    tests.add(test);
    (sources[test] ??= []).push(`${kind}:${ruleId}`);
    let contribution = contributions.find(
      (item) => item.file === file && item.rule === ruleId && item.kind === kind,
    );
    if (!contribution) {
      contribution = { file, rule: ruleId, kind, tests: [] };
      contributions.push(contribution);
    }
    if (!contribution.tests.includes(test)) contribution.tests.push(test);
  };
  // allTests 规则（依赖清单与锁文件）：影响面没法按文件名推断，整份测试清单都选上。
  const addAll = (file, rule) => {
    for (const test of allTests) add(test, file, rule.id, 'all');
  };
  const addFixed = (file, rule) => {
    for (const test of table.fixedGroups?.[rule.group] ?? []) {
      add(test, file, rule.id, 'fixed');
    }
  };
  const addDerived = (file, rule, stem) => {
    const roots = (rule.searchRoots ?? []).map((item) => `${item}/`);
    for (const test of allTests) {
      if (roots.length && !roots.some((item) => test.startsWith(item))) continue;
      if (matchesStem(stem, test, table)) add(test, file, rule.id, 'name');
    }
  };

  for (const file of changed) {
    if (isDoc(file, table)) continue;
    const relative = file.startsWith('app-local/') ? file.slice('app-local/'.length) : file;
    const rule = (table.rules ?? []).find((item) => matchesAny(file, item.paths));
    if (!rule) {
      unmapped.push(file);
      continue;
    }
    if (!matchedFiles.includes(file)) matchedFiles.push(file);
    if (rule.allTests) addAll(file, rule);
    if (rule.group) addFixed(file, rule);
    if (rule.derive === 'testFile' && /\.(?:test|spec)\.(?:ts|tsx)$/u.test(relative)) {
      add(relative, file, rule.id, 'testFile');
    }
    if (rule.derive === 'moduleTokens' || rule.derive === 'testFile') {
      addDerived(file, rule, stemForFile(file, table));
    }
    if (rule.derive === 'areaToken') addDerived(file, rule, stemForArea(file, table));
  }
  return {
    tests: [...tests].sort(),
    unmapped: [...new Set(unmapped)].sort(),
    matchedFiles,
    sources,
    contributions,
  };
}

/**
 * S2：显式「源文件 → 测试」登记。登记命中的源文件一定选到登记的测试；
 * 登记表之外仍走 test-modules.json 的旧规则（含派生），不砍已有覆盖。
 */
function registryTests(changed, registry, table, allTests) {
  const tests = new Set();
  const matchedFiles = [];
  const sources = {};
  const contributions = [];
  const add = (test, file, entry) => {
    if (!allTests.includes(test)) return;
    tests.add(test);
    (sources[test] ??= []).push(`registry:${entry.id}`);
    let contribution = contributions.find(
      (item) => item.file === file && item.rule === entry.id && item.kind === 'registry',
    );
    if (!contribution) {
      contribution = { file, rule: entry.id, kind: 'registry', tests: [] };
      contributions.push(contribution);
    }
    if (!contribution.tests.includes(test)) contribution.tests.push(test);
  };
  for (const file of changed) {
    if (isDoc(file, table)) continue;
    for (const entry of registry.entries ?? []) {
      if (!matchesAny(file, entry.sources)) continue;
      if (!matchedFiles.includes(file)) matchedFiles.push(file);
      for (const test of entry.tests ?? []) add(test, file, entry);
    }
  }
  return {
    tests: [...tests].sort(),
    matchedFiles,
    sources,
    contributions,
  };
}

function lintFiles(root, changed) {
  return changed
    .filter((file) => file.startsWith('app-local/'))
    .map((file) => file.slice('app-local/'.length))
    .filter((file) => /\.(?:[cm]?[jt]sx?)$/u.test(file))
    .filter((file) => existsSync(path.join(root, 'app-local', file)))
    .sort();
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  // 映射表从给定仓库根读：临时仓库夹具必须能自带规则，不能误用脚本所在真仓库的表。
  const tableFile = path.join(options.root, 'scripts', 'ci', 'test-modules.json');
  const table = JSON.parse(readFileSync(tableFile, 'utf8'));
  const dry = Boolean(options.dryRun);
  const [dryBase, dryHead] = options.dryRun ?? [];

  let baseRef = options.base;
  let headRef = 'HEAD';
  if (dry) {
    [baseRef, headRef] = [dryBase, dryHead];
  } else if (!baseRef) {
    baseRef =
      git(options.root, ['merge-base', 'HEAD', 'origin/main'], { optional: true }) ??
      git(options.root, ['rev-parse', 'HEAD']);
  }

  const committed = git(options.root, [
    'diff',
    '--name-only',
    `${baseRef}...${headRef}`,
  ]);
  const local = dry
    ? ''
    : [
        git(options.root, ['diff', '--cached', '--name-only']),
        git(options.root, ['ls-files', '--other', '--modified', '--exclude-standard']),
      ].join('\n');
  let changed = [...new Set([...splitLines(committed), ...splitLines(local)])].sort();
  // --out 是选测器自己的产物：它留在工作区里不该被当成一次源码改动。
  if (options.out) {
    const outRel = toPosix(path.relative(options.root, path.resolve(options.out)));
    if (outRel && !outRel.startsWith('..')) {
      changed = changed.filter((file) => file !== outRel);
    }
  }

  // 空改动（分支与基线一致、在 main 上、提交后忘了什么）：0 改动不能当成通过（R-148）。
  if (changed.length === 0) {
    console.error(
      `[select-tests] GATE_NO_CHANGES: 改动集为空（${dry ? `${baseRef}...${headRef}` : `${baseRef}...HEAD + 未提交改动`}），没有可选的测试。`,
    );
    console.error('[select-tests] 空改动不算通过：要么在分支上提交/改文件，要么明确说明为什么没有改动。');
    process.exit(1);
  }

  const profile = options.profile;
  const docOnly = changed.every((file) => isDoc(file, table));
  const allTests = listTests(options.root, table);
  const registryFile = path.join(options.root, 'scripts', 'ci', 'source-test-registry.json');
  const registry = existsSync(registryFile)
    ? JSON.parse(readFileSync(registryFile, 'utf8'))
    : { entries: [] };
  const registered = registryTests(changed, registry, table, allTests);
  let mode;
  let reason;
  let tests;
  let sources = {};
  let contributions = [];
  let coverageContributions = [];
  const fileCoverage = {};
  if (docOnly) {
    mode = 'doc-only';
    reason = `全部 ${changed.length} 个改动文件都是文档，只跑文档守门；selected=0`;
    tests = [];
  } else {
    const precise = preciseTests(options.root, changed);
    const limit = table.preciseLimit ?? 40;
    const useMapping = precise.length === 0 || precise.length > limit;
    let mapped = null;
    let unmapped = [];
    if (useMapping) {
      mapped = mappedTests(options.root, changed, table, allTests);
      // 登记表认得的源文件不算「没有规则认得」。
      unmapped = mapped.unmapped.filter((file) => !registered.matchedFiles.includes(file));
    }
    // 未映射判红维持现行口径：只在回落到映射时检查，精确模式不查。
    if (unmapped.length > 0) {
      for (const file of unmapped) {
        console.error(`[select-tests] GATE_UNMAPPED_CHANGE: ${file}`);
      }
      console.error('[select-tests] 没有规则认得这些非文档改动，先登记模块映射再跑快速档。');
      process.exit(1);
    }
    if (useMapping) {
      mode = 'mapping';
      reason =
        precise.length === 0
          ? `依赖集合为空，已回落到模块映射（${changed.length} 个改动文件）`
          : `依赖集合过大，已回落到模块映射（${precise.length} 个测试文件 > 上限 ${limit}）`;
      tests = mapped.tests;
      sources = mapped.sources;
      contributions = [...mapped.contributions];
      coverageContributions = [...mapped.contributions];
    } else {
      mode = 'precise';
      reason = `依赖闭包 ${precise.length} 个测试文件，未超过上限 ${limit}`;
      tests = [...precise].sort();
      for (const test of tests) sources[test] = ['precise'];
      // 精确模式也按规则算一遍逐文件派生，只用于「这个源文件有没有测试派生」的检查；
      // 不改变精确集合本身（既有口径：精确模式不查未映射、不并入映射结果）。
      coverageContributions = [...mappedTests(options.root, changed, table, allTests).contributions];
    }
    // S2：登记表与原有选法取并集，固定清单不取代派生出来的覆盖。
    for (const [test, from] of Object.entries(registered.sources)) {
      sources[test] = [...new Set([...(sources[test] ?? []), ...from])];
    }
    contributions.push(...registered.contributions);
    coverageContributions.push(...registered.contributions);
    tests = [...new Set([...tests, ...registered.tests])].sort();
    if (registered.matchedFiles.length > 0) {
      reason += `；登记表命中 ${registered.matchedFiles.length} 个源文件`;
    }

    // R-148 选测补洞（设计 2.4）：
    //   - 非文档改动的任何一个源文件，派生不出测试就失败，不再被别的文件凑出的测试掩盖；
    //   - 共用组件/共用测试辅助件不能只靠文件名匹配：要么登记到全部直接引用它的测试
    //     （登记表 / 固定组），要么在 pr 档落对应的风险组（client-shared / test-helpers）；
    //   - 例外只在 source-test-registry.json 的 allowZeroTests 里逐条登记并写明理由。
    const sharedPatterns = table.sharedComponentPatterns ?? [];
    const allowZeroEntries = registry.allowZeroTests ?? [];
    const contributionsFor = (file) =>
      coverageContributions.filter((item) => item.file === file);
    const allowZeroFor = (file) =>
      allowZeroEntries.find(
        (entry) =>
          matchesAny(file, entry.sources ?? []) &&
          String(entry.reason ?? '').trim().length > 0,
      );
    const sharedErrors = [];
    const uncovered = [];
    for (const file of changed) {
      if (isDoc(file, table)) continue;
      if (isTestFile(file)) {
        fileCoverage[file] = { coveredBy: tests.includes(file.slice('app-local/'.length)) ? 'test-file' : 'test-file-not-selected' };
        continue;
      }
      const allowZero = allowZeroFor(file);
      if (allowZero) {
        fileCoverage[file] = {
          coveredBy: 'allow-zero-tests',
          reason: allowZero.reason ?? '',
        };
        continue;
      }
      const own = contributionsFor(file);
      const isShared = matchesAny(file, sharedPatterns);
      if (isShared) {
        if (profile === 'pr') {
          // pr 档按 sharedRiskGroupRules 落对应风险组（client-shared / test-helpers）。
          fileCoverage[file] = {
            coveredBy: `risk-group:${sharedRiskGroupFor(file, table)}`,
          };
          continue;
        }
        if (own.some((item) => ['registry', 'fixed', 'all'].includes(item.kind))) {
          fileCoverage[file] = {
            coveredBy: 'shared-component-registered',
            rules: own.map((item) => `${item.kind}:${item.rule}`),
          };
          continue;
        }
        sharedErrors.push(file);
        continue;
      }
      if (own.length > 0) {
        fileCoverage[file] = {
          coveredBy: 'rule-or-registry',
          rules: own.map((item) => `${item.kind}:${item.rule}`),
        };
        continue;
      }
      uncovered.push(file);
    }
    if (sharedErrors.length > 0) {
      for (const file of sharedErrors) {
        console.error(
          `[select-tests] GATE_SHARED_COMPONENT_UNREGISTERED: ${file}（合并前档会落组 ${sharedRiskGroupFor(file, table)}）`,
        );
      }
      console.error(
        '[select-tests] 共用件不能只靠文件名匹配：在 source-test-registry.json 登记到全部直接引用它的测试，或走 pr 档的风险组（合并前档会落组）。',
      );
      process.exit(1);
    }
    if (uncovered.length > 0) {
      // 还没有规则/登记的改动源文件：看选中的测试有没有真的引用到它（import 链）。
      const importedBySelected = testsReachingTargets(options.root, tests, uncovered);
      const zeroFiles = [];
      for (const file of uncovered) {
        if (importedBySelected.has(file)) {
          fileCoverage[file] = { coveredBy: 'imported-by-selected-test' };
        } else {
          zeroFiles.push(file);
        }
      }
      if (zeroFiles.length > 0) {
        for (const file of zeroFiles) {
          console.error(`[select-tests] GATE_ZERO_SELECTION: ${file}`);
        }
        console.error(
          '[select-tests] 这些非文档改动文件一条测试都没派生出来（或选中测试没有引用它）。补规则/登记；确实允许零派生时在 source-test-registry.json 的 allowZeroTests 里写明理由。',
        );
        process.exit(1);
      }
    }
  }

  const selection = {
    mode,
    reason,
    base: baseRef,
    head: headRef,
    changed,
    tests,
    count: tests.length,
    lintFiles: lintFiles(options.root, changed),
    registryMatched: registered.matchedFiles,
    profile,
    fileCoverage,
    sources,
    contributions,
  };
  if (options.out) {
    mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });
    writeFileSync(options.out, `${JSON.stringify(selection, null, 2)}\n`);
  }
  console.log(
    `[select-tests] 改动集：${dry ? `${baseRef}...${headRef}` : `${baseRef}...HEAD + 未提交改动`}，${changed.length} 个文件`,
  );
  console.log(`[select-tests] MODE=${mode}`);
  console.log(`[select-tests] REASON=${reason}`);
  console.log(`[select-tests] COUNT=${tests.length}`);
  console.log(
    tests.length === 0
      ? '[select-tests] SELECTED=0（文档改动不选测试，只跑文档守门）'
      : `[select-tests] SELECTED=${tests.length}`,
  );
  for (const test of tests) console.log(`  ${test}`);
}

try {
  main();
} catch (error) {
  console.error(`[select-tests] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
