#!/usr/bin/env node
// R-148 合并前风险组规划器：只判断「改动路径命中了哪些风险组、每组要跑哪些测试」，不跑测试。
//
// 用法：
//   node scripts/ci/pr-plan.mjs --root <仓库根> --selection .ci/selected-tests.json [--out <json>]
//   node scripts/ci/pr-plan.mjs --root <仓库根> --base <基准> --head <头> [--out <json>]
//   node scripts/ci/pr-plan.mjs --root <仓库根> --changed <路径> [--changed <路径> ...] [--out <json>]
//
// 分组规则在 scripts/ci/risk-groups.json（与 select-tests 同目录、同在仓库里）。

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '../..');

function usage(message) {
  if (message) console.error(`[pr-plan] ${message}`);
  console.error(
    '用法：pr-plan.mjs --root <仓库根> (--selection <json> | --base <基准> --head <头> | --changed <路径>...) [--out <json>]',
  );
  process.exit(2);
}

function parseArgs(argv) {
  const options = { root: DEFAULT_ROOT, selection: null, base: null, head: null, out: null, changed: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root') options.root = argv[++i];
    else if (arg === '--selection') options.selection = argv[++i];
    else if (arg === '--base') options.base = argv[++i];
    else if (arg === '--head') options.head = argv[++i];
    else if (arg === '--out') options.out = argv[++i];
    else if (arg === '--changed') options.changed.push(argv[++i]);
    else if (arg === '-h' || arg === '--help') usage();
    else usage(`未知参数：${arg}`);
  }
  for (const value of [options.root, options.selection, options.base, options.head, options.out, ...options.changed]) {
    if (value === undefined || value === '') usage('参数缺少取值');
  }
  options.root = path.resolve(options.root);
  return options;
}

function git(root, args) {
  const result = spawnSync('git', ['-C', root, '-c', 'core.quotepath=off', ...args], { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} 失败：${(result.stderr ?? '').trim()}`);
  }
  return (result.stdout ?? '').trim();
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
  return [...new Set(files.map((file) => path.relative(path.join(root, 'app-local'), file).split(path.sep).join('/')))]
    .filter((file) => /\.(?:test|spec)\.(?:ts|tsx)$/u.test(file))
    .sort();
}

function resolveGroupTests(group, allTests) {
  const tests = new Set();
  const roots = group.tests?.roots ?? [];
  for (const dir of group.tests?.directories ?? []) {
    const prefix = dir.endsWith('/') ? dir : `${dir}/`;
    for (const test of allTests) if (test.startsWith(prefix)) tests.add(test);
  }
  const forFilters = roots.length > 0
    ? allTests.filter((test) => roots.some((root) => test.startsWith(root.endsWith('/') ? root : `${root}/`)))
    : allTests;
  for (const filter of group.tests?.filters ?? []) {
    for (const test of forFilters) if (test.includes(filter)) tests.add(test);
  }
  for (const glob of group.tests?.globs ?? []) {
    const pattern = globToRegExp(glob);
    for (const test of allTests) if (pattern.test(test)) tests.add(test);
  }
  return [...tests].sort();
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const riskFile = path.join(options.root, 'scripts', 'ci', 'risk-groups.json');
  if (!existsSync(riskFile)) throw new Error(`读不到风险组规则：${riskFile}`);
  const risk = JSON.parse(readFileSync(riskFile, 'utf8'));
  const tableFile = path.join(options.root, 'scripts', 'ci', 'test-modules.json');
  const table = JSON.parse(readFileSync(tableFile, 'utf8'));

  let changed = [];
  if (options.selection) {
    const selection = JSON.parse(readFileSync(options.selection, 'utf8'));
    changed = Array.isArray(selection.changed) ? selection.changed : [];
  } else if (options.changed.length > 0) {
    changed = [...options.changed];
  } else if (options.base && options.head) {
    changed = git(options.root, ['diff', '--name-only', `${options.base}...${options.head}`])
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  } else {
    usage('需要 --selection、--changed 或 --base/--head 之一');
  }
  changed = [...new Set(changed)].sort();

  const allTests = listTests(options.root, table);
  const groups = [];
  const groupTests = new Set();
  const fileToGroups = new Map(changed.map((file) => [file, []]));
  for (const [id, group] of Object.entries(risk.groups ?? {})) {
    const trigger = group.trigger ?? {};
    const triggerFiles = changed.filter(
      (file) =>
        (matchesAny(file, trigger.paths) && !matchesAny(file, trigger.excludePaths)) ||
        matchesAny(file, trigger.extraPaths),
    );
    if (triggerFiles.length === 0) continue;
    const testFiles = resolveGroupTests(group, allTests);
    for (const test of testFiles) groupTests.add(test);
    for (const file of triggerFiles) fileToGroups.get(file).push(id);
    groups.push({
      id,
      description: group.description ?? '',
      triggerFiles,
      tests: testFiles,
      testCount: testFiles.length,
      estimatedSeconds: group.estimatedSeconds ?? null,
      estimateNote: group.estimateNote ?? '',
    });
  }
  const tests = [...groupTests].sort();
  const plan = {
    changed,
    groups,
    riskGroups: groups.map((group) => group.id),
    tests,
    testCount: tests.length,
    fileToGroups: Object.fromEntries(fileToGroups),
  };
  if (options.out) {
    mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });
    writeFileSync(options.out, `${JSON.stringify(plan, null, 2)}\n`);
  }
  console.log(`[pr-plan] 改动 ${changed.length} 个文件，命中风险组 ${groups.length} 个`);
  for (const file of changed) {
    const ids = fileToGroups.get(file);
    console.log(`  ${file} → ${ids.length > 0 ? ids.join(', ') : '—'}`);
  }
  for (const group of groups) {
    console.log(
      `[pr-plan] 组 ${group.id}：触发 ${group.triggerFiles.length} 个文件，测试 ${group.testCount} 条，预计 ${group.estimatedSeconds ?? '?'}s（${group.estimateNote}）`,
    );
  }
  console.log(`[pr-plan] 风险组测试并集：${tests.length} 条`);
}

try {
  main();
} catch (error) {
  console.error(`[pr-plan] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
