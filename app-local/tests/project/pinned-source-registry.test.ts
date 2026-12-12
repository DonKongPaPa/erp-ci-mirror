// @vitest-environment node
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * R-084 的 S2 补丁守门：钉值测试断言的清单由源文件决定，但测试名与实现文件名
 * 不相似时，test-modules.json 的 areaToken/moduleTokens 派生选不中它，显式登记
 * 是唯一的兜底。
 *
 * 「哪些是钉值测试」按**文件内容**判定，不靠人写标记：一次 toEqual/toStrictEqual
 * 调用的实参里出现 ≥8 个字符串字面量（清单/路径/名称的特征）。文件头的
 * @pinned-source-test 只是「这份我确认过了」的加速路径，不是发现新测试的唯一
 * 途径 —— 没标记但内容符合判据的，同样被检查。
 *
 * 阈值 8 是实测取舍，不是拍脑袋：扫现有 tests/client/（294 个文件），
 * ≥3 个字符串字面量命中 72 个测试、238 条缺口（等于全量报账）；
 * ≥5 命中 36 个测试、110 条缺口（仍偏宽）；
 * ≥8 命中 15 个测试、50 条缺口（落在 5–20 的目标区间），故取 8。
 * 要改阈值必须重扫并把三组数字一起更新，不许只改数字放过新缺口。
 *
 * 存量缺口记在 scripts/ci/pinned-source-gaps.json，断言只减不增；修一条就从这个
 * 文件里删一条，不许靠白名单把新缺口收掉。
 */
const repoRoot = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');
const appRoot = path.join(repoRoot, 'app-local');
const clientTestDir = path.join(appRoot, 'tests', 'client');
const MARKER = '@pinned-source-test';
const MIN_STRING_LITERALS = 8;

interface RegistryEntry {
  id: string;
  sources: string[];
  tests: string[];
}
interface RegistryData {
  entries: RegistryEntry[];
}
interface Rule {
  id: string;
  paths: string[];
  derive?: string;
  group?: string;
  allTests?: boolean;
}
interface MappingTable {
  stemSuffixes?: string[];
  stopwords?: string[];
  rules?: Rule[];
  fixedGroups?: Record<string, string[]>;
}
interface GapBaseline {
  version: number;
  recordedAt: string;
  reason: string;
  note: string;
  gaps: string[];
}

const registry = JSON.parse(
  readFileSync(path.join(repoRoot, 'scripts', 'ci', 'source-test-registry.json'), 'utf8'),
) as RegistryData;
const table = JSON.parse(
  readFileSync(path.join(repoRoot, 'scripts', 'ci', 'test-modules.json'), 'utf8'),
) as MappingTable;
const baseline = JSON.parse(
  readFileSync(path.join(repoRoot, 'scripts', 'ci', 'pinned-source-gaps.json'), 'utf8'),
) as GapBaseline;

// 这些不是钉值断言的实现源：文案由 locale 登记统一覆盖，ui/ 是组件库。
const INFRASTRUCTURE_PREFIXES = [
  'app-local/client/locales/',
  'app-local/client/components/ui/',
];
const STRING_LITERAL = /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/gu;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/u, '\\$&');
}

function globToRegExp(glob: string): RegExp {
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

function matchesAny(file: string, patterns: readonly string[] = []): boolean {
  return patterns.some((pattern) => globToRegExp(pattern).test(file));
}

function singular(word: string): string {
  return word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word;
}

function stemWords(name: string): string[] {
  const suffixes = table.stemSuffixes ?? ['resources', 'schemas', 'provider', 'providers'];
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

function stemForFile(file: string): string[] {
  return stemWords((file.split('/').pop() ?? '').replace(/\.[^.]+$/u, ''));
}

function stemForArea(file: string): string[] {
  const index = file.indexOf('/client/');
  if (index < 0) return [];
  const [first = ''] = file.slice(index + '/client/'.length).split('/');
  const area = first.replace(/\.[^.]+$/u, '');
  return area && area !== 'client' ? stemWords(area) : [];
}

function matchesStem(stem: string[], test: string): boolean {
  if (stem.length === 0) return false;
  const name = (test.split('/').pop() ?? '')
    .replace(/\.(?:test|spec)\.[^.]+$/u, '')
    .replace(/\.[^.]+$/u, '');
  const words = new Set(stemWords(name));
  return stem.every((word) => words.has(word));
}

/** 与 select-tests.mjs 的映射模式同口径：源文件的规则能不能选到这个测试。 */
function ruleSelects(source: string, test: string): string | null {
  const rule = (table.rules ?? []).find((item) => matchesAny(source, item.paths));
  if (!rule) return null;
  if (rule.allTests) return `${rule.id}:all`;
  if (rule.group && (table.fixedGroups?.[rule.group] ?? []).includes(test)) {
    return `${rule.id}:fixed`;
  }
  const relative = source.startsWith('app-local/') ? source.slice('app-local/'.length) : source;
  if (rule.derive === 'testFile' && /\.(?:test|spec)\.(?:ts|tsx)$/u.test(relative) && relative === test) {
    return `${rule.id}:testFile`;
  }
  if ((rule.derive === 'moduleTokens' || rule.derive === 'testFile') && matchesStem(stemForFile(source), test)) {
    return `${rule.id}:${rule.derive}`;
  }
  if (rule.derive === 'areaToken' && matchesStem(stemForArea(source), test)) {
    return `${rule.id}:areaToken`;
  }
  return null;
}

function registrySelects(data: RegistryData, source: string, test: string): string | null {
  const entry = (data.entries ?? []).find(
    (item) => matchesAny(source, item.sources) && (item.tests ?? []).includes(test),
  );
  return entry?.id ?? null;
}

/** 每次 toEqual/toStrictEqual 调用的实参（括号配对，字符串整体跳过）。 */
function assertionBodies(content: string): string[] {
  const bodies: string[] = [];
  for (const match of content.matchAll(/\b(?:toStrictEqual|toEqual)\s*\(/gu)) {
    let depth = 1;
    let cursor = match.index + match[0].length;
    while (cursor < content.length && depth > 0) {
      const char = content[cursor];
      if (char === "'" || char === '"' || char === '`') {
        const quote = char;
        cursor += 1;
        while (cursor < content.length) {
          if (content[cursor] === '\\') {
            cursor += 2;
            continue;
          }
          if (content[cursor] === quote) {
            cursor += 1;
            break;
          }
          cursor += 1;
        }
        continue;
      }
      if (char === '(') depth += 1;
      else if (char === ')') depth -= 1;
      cursor += 1;
    }
    bodies.push(content.slice(match.index + match[0].length, cursor - 1));
  }
  return bodies;
}

/** 钉值判据：内容特征优先，标记只是一条加速路径。 */
function isPinned(content: string): boolean {
  if (content.includes(MARKER)) return true;
  return assertionBodies(content).some(
    (body) => [...body.matchAll(STRING_LITERAL)].length >= MIN_STRING_LITERALS,
  );
}

function clientSourceImports(content: string): string[] {
  const sources = new Set<string>();
  for (const match of content.matchAll(/from\s+'(\.\.\/)+client\/([^']+)'/gu)) {
    const spec = match[2].replace(/\.[cm]?jsx?$/u, '');
    const base = path.join(appRoot, 'client', spec);
    const resolved = ['.ts', '.tsx', '/index.ts', '/index.tsx']
      .map((suffix) => `${base}${suffix}`)
      .find((candidate) => existsSync(candidate));
    if (resolved) {
      sources.add(path.relative(repoRoot, resolved).split(path.sep).join('/'));
    }
  }
  return [...sources].sort();
}

function pinnedTests(): string[] {
  return readdirSync(clientTestDir)
    .filter((name) => /\.test\.tsx?$/u.test(name))
    .filter((name) => isPinned(readFileSync(path.join(clientTestDir, name), 'utf8')))
    .map((name) => `tests/client/${name}`)
    .sort();
}

/**
 * 返回「测试 ← 源文件」清单：钉值测试依赖的源文件既没登记、规则也选不到。
 * virtualTests 只在内存里模拟新文件，给负对照用，不写磁盘。
 */
function findGaps(data: RegistryData, virtualTests: Record<string, string> = {}): string[] {
  const gaps: string[] = [];
  const tests = [...pinnedTests(), ...Object.keys(virtualTests)].sort();
  for (const test of tests) {
    const content = virtualTests[test] ?? readFileSync(path.join(appRoot, test), 'utf8');
    if (!isPinned(content)) continue;
    for (const source of clientSourceImports(content)) {
      if (INFRASTRUCTURE_PREFIXES.some((prefix) => source.startsWith(prefix))) continue;
      if (registrySelects(data, source, test) || ruleSelects(source, test)) continue;
      gaps.push(`${test} ← ${source}`);
    }
  }
  return [...new Set(gaps)].sort();
}

describe('钉值测试的源文件登记', () => {
  it('按内容认钉值测试：没标记但含长清单断言的文件也要被认出来', () => {
    const content = `
      it('catalog', () => {
        expect(names).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
      });
    `;
    expect(isPinned(content), '≥8 个字符串字面量的断言必须判为钉值').toBe(true);
    expect(isPinned("it('small', () => expect(a).toEqual(['a', 'b']));"), '短断言不该误判').toBe(false);
    expect(isPinned(`// ${MARKER}\nit('x', () => expect(a).toEqual([]));`), '标记是加速路径').toBe(true);
  });

  it('存量缺口只减不增，新缺口不许静默收掉', () => {
    const gaps = findGaps(registry);
    const added = gaps.filter((gap) => !baseline.gaps.includes(gap));
    expect(
      added,
      `出现未登记的钉值测试依赖（新增缺口）：\n${added.join('\n')}\n要么在 scripts/ci/source-test-registry.json 补登记，要么确认规则能选到；不许直接改基线。`,
    ).toEqual([]);
    expect(
      gaps.length,
      `存量缺口只许减少：当前 ${gaps.length} 条，基线 ${baseline.gaps.length} 条；修掉一条就从基线删一条`,
    ).toBeLessThanOrEqual(baseline.gaps.length);
  });

  it('负对照：新写一个符合判据但不登记的钉值测试，守门必须抓到', () => {
    const virtual = {
      'tests/client/virtual-pinned.test.tsx': `
        import { createApp } from '../../client/app.js';
        it('catalog', () => {
          expect(names).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
        });
      `,
    };
    const gaps = findGaps(registry, virtual);
    expect(
      gaps,
      '新钉值测试没有登记却没报缺口，说明只标记才检查，等于没防忘记',
    ).toContain('tests/client/virtual-pinned.test.tsx ← app-local/client/app.ts');
  });

  it('负对照：删掉一个登记条目里的测试，守门必须报出漏登记', () => {
    const entry = registry.entries.find((item) => item.id === 'settingsCatalog');
    expect(entry, '登记表里找不到 settingsCatalog 条目').toBeDefined();
    const removed = entry!.tests[0];
    const broken: RegistryData = {
      entries: registry.entries.map((item) =>
        item.id === 'settingsCatalog'
          ? { ...item, tests: item.tests.filter((test) => test !== removed) }
          : item,
      ),
    };
    const gaps = findGaps(broken);
    expect(
      gaps.some((gap) => gap.startsWith(`${removed} ← `)),
      `删掉 ${removed} 的登记后守门没有变红，说明它是真空断言`,
    ).toBe(true);
  });
});
