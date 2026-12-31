import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import enUS from '../../client/locales/en-US.ts';
import zhCN from '../../client/locales/zh-CN.ts';
import { WORK_ORDER_RULE_REASONS } from '../../client/pages/work-orders/model.ts';
import serverEnUS from '../../server/locales/en-US.ts';
import serverZhCN from '../../server/locales/zh-CN.ts';
import { REPORT_DEFINITIONS } from '../../server/providers/report-definitions.ts';

const clientDirectory = path.resolve(import.meta.dirname, '../../client');

/** Every addressable key of a locale, as the dot-separated path `t()` is called with. */
function translationKeys(
  resource: Record<string, unknown>,
  prefix = '',
): string[] {
  return Object.entries(resource).flatMap(([key, value]) => {
    if (!prefix && key === 'overrides') return [];
    const keyPath = prefix ? prefix + '.' + key : key;
    return value && typeof value === 'object'
      ? translationKeys(value as Record<string, unknown>, keyPath)
      : [keyPath.replace(/_(?:zero|one|two|few|many|other)$/u, '')];
  });
}

/** 递归收集词表里的所有字符串值：编号前缀写在值里就会直接上屏。 */
function translationValues(resource: unknown, collected: string[] = []): string[] {
  if (typeof resource === 'string') {
    collected.push(resource);
  } else if (resource && typeof resource === 'object') {
    for (const value of Object.values(resource as Record<string, unknown>)) {
      translationValues(value, collected);
    }
  }
  return collected;
}

function sourceFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(entryPath);
    return /\.tsx?$/u.test(entry.name) &&
      !entryPath.includes(`${path.sep}locales${path.sep}`)
      ? [entryPath]
      : [];
  });
}

const english = new Set(translationKeys(enUS as Record<string, unknown>));
const chinese = new Set(translationKeys(zhCN as Record<string, unknown>));
/** The literal first argument of `t()`: `t('projects.title')`, but not the prefix of `t('appearance.' + mode)`. */
const calledKey = /\bt\(\s*'([^'$]+)'(?!\s*\+)/gu;
/** A key completed by concatenation, `t('appearance.' + mode)`: only its prefix is static. */
const concatenatedKey = /\bt\(\s*'([^']+)'\s*\+/gu;
/** A key a route or registry names for later translation: `navigation: { title: 'navigation.projects' }`. */
const namedKey =
  /\b(?:title|labelKey):\s*'([a-zA-Z][a-zA-Z0-9]*(?:\.[a-zA-Z0-9]+)+)'/gu;
/** A key the code completes at runtime, such as ``t(`projects.status.${status}`)``: only its prefix is static. */
const interpolatedKey = /\bt\(\s*\x60([^\x60]*?)\x24\{/gu;
/** `useTranslation('@nocobase/app-plugin-file')`: the file translates in a plugin's namespace, not the application's. */
const pluginNamespace = /\buseTranslation\(\s*'/u;

interface References {
  readonly file: string;
  readonly keys: readonly string[];
  readonly prefixes: readonly string[];
}

/**
 * The keys and key prefixes one source file references. Comment lines are skipped, and the rest is scanned as one
 * text, so a `t(` call that Prettier wrapped onto several lines is still read.
 */
function scan(source: string): {
  readonly keys: Set<string>;
  readonly prefixes: Set<string>;
} {
  const code = source
    .split('\n')
    .filter((line) => !/^\s*(?:\/\/|\*)/u.test(line))
    .join('\n');
  const keys = new Set<string>();
  const prefixes = new Set<string>();
  for (const match of code.matchAll(calledKey)) keys.add(match[1]);
  for (const match of code.matchAll(namedKey)) keys.add(match[1]);
  for (const match of code.matchAll(interpolatedKey)) prefixes.add(match[1]);
  for (const match of code.matchAll(concatenatedKey)) prefixes.add(match[1]);
  return { keys, prefixes };
}

function referencedKeys(): References[] {
  return sourceFiles(clientDirectory).flatMap((file) => {
    const source = fs.readFileSync(file, 'utf8');
    if (pluginNamespace.test(source)) return [];
    const { keys, prefixes } = scan(source);
    return [
      {
        file: path.relative(clientDirectory, file),
        keys: [...keys].sort(),
        prefixes: [...prefixes].sort(),
      },
    ];
  });
}

describe('application translations', () => {
  const references = referencedKeys();

  const missing = (written: ReadonlySet<string>): string[] =>
    references.flatMap(({ file, keys }) =>
      keys
        .filter((key) => !written.has(key))
        .map((key) => key + ' (' + file + ')'),
    );
  const missingFamilies = (written: ReadonlySet<string>): string[] =>
    references.flatMap(({ file, prefixes }) =>
      prefixes
        .filter((prefix) => ![...written].some((key) => key.startsWith(prefix)))
        .map((prefix) => prefix + '… (' + file + ')'),
    );

  it('reads the keys the application uses', () => {
    // Guards the scan itself: a regex that quietly stops matching would turn this suite into a no-op.
    expect(
      references.reduce((total, { keys }) => total + keys.length, 0),
    ).toBeGreaterThan(10);
  });

  it('reads a t() call that Prettier wrapped onto several lines', () => {
    expect([
      ...scan("t(\n  'projects.delete.title',\n  { name },\n)").keys,
    ]).toEqual(['projects.delete.title']);
  });

  it('translates every key the application uses into English', () => {
    expect(missing(english)).toEqual([]);
  });

  it('translates every key the application uses into Chinese', () => {
    expect(missing(chinese)).toEqual([]);
  });

  it('translates the key families the application completes at runtime', () => {
    expect(missingFamilies(english)).toEqual([]);
    expect(missingFamilies(chinese)).toEqual([]);
  });
});

/** 服务端按 ProductionRuleCode 取词条，客户端按 reason 取词条；两边是同一组工单规则。 */
const WORK_ORDER_SERVER_KEYS: Readonly<Record<string, string>> = {
  WO_NOT_FOUND: 'not-found',
  WO_STATE_INVALID: 'state-invalid',
  WO_BOM_NOT_EFFECTIVE: 'bom-not-effective',
  WO_NOT_EDITABLE: 'not-editable',
  WO_OPERATION_NOT_IN_ROUTE: 'operation-not-in-route',
  WO_INVALID_INPUT: 'invalid-input',
  WORK_ORDER_NOT_COPYABLE: 'not-copyable',
  INTERNAL_ORDER_NOT_COMPLETED: 'internal-not-completed',
  WO_NO_OPERATIONS: 'no-operations',
};

describe('工单规则码两语文案', () => {
  const at = (source: unknown, key: string): unknown =>
    key.split('.').reduce<unknown>(
      (parent, part) =>
        parent && typeof parent === 'object'
          ? (parent as Record<string, unknown>)[part]
          : undefined,
      source,
    );

  const human = (message: unknown, code: string, locale: string): string => {
    expect(typeof message, `${locale} 缺 ${code} 的文案`).toBe('string');
    const text = (message as string).trim();
    expect(text, `${locale} 的 ${code} 文案不能为空`).not.toBe('');
    expect(text, `${locale} 的 ${code} 不能把规则码端给用户`).not.toContain(code);
    expect(text, `${locale} 的 ${code} 不能回落英文原话`).not.toContain(
      'Production rule violated',
    );
    return text;
  };

  it('清单与服务端 rule reason 表逐码对齐', () => {
    expect([...WORK_ORDER_RULE_REASONS].sort()).toEqual(
      Object.keys(WORK_ORDER_SERVER_KEYS).sort(),
    );
  });

  it.each([
    ['zh-CN', zhCN, /[\u4e00-\u9fa5]/u],
    ['en-US', enUS, null],
  ] as const)('%s 客户端逐码有可读的工单规则文案', (locale, copy, cjk) => {
    for (const code of WORK_ORDER_RULE_REASONS) {
      const text = human(at(copy, `workOrders.rules.${code}`), code, locale);
      if (cjk) expect(text, `${locale}/${code} 必须是中文`).toMatch(cjk);
    }
  });

  it.each([
    ['zh-CN', serverZhCN, /[\u4e00-\u9fa5]/u],
    ['en-US', serverEnUS, null],
  ] as const)('%s 服务端逐码有可读的工单规则文案', (locale, copy, cjk) => {
    for (const code of WORK_ORDER_RULE_REASONS) {
      const serverKey = WORK_ORDER_SERVER_KEYS[code];
      expect(serverKey, `${code} 必须在服务端 reason 表里`).toBeDefined();
      const text = human(
        at(copy, `workOrders.errors.${serverKey}`),
        code,
        locale,
      );
      if (cjk) expect(text, `${locale}/${code} 必须是中文`).toMatch(cjk);
    }
  });
});

/**
 * 报表中心的标题与列名走另一条通道：服务端下发 titleKey / labelKey，客户端用 t(key) 逐字取词。
 * 源码里没有任何 t('…') 字面量，所以上面的扫描看不见它们，服务端加报表忘了补词也不会红。
 */
describe('报表中心下发的标题与列名守门', () => {
  const dispatchedKeys = [
    ...REPORT_DEFINITIONS.map(({ titleKey }) => titleKey),
    ...REPORT_DEFINITIONS.flatMap(({ columns }) =>
      columns.map(({ labelKey }) => labelKey),
    ),
  ];
  const uniqueKeys = [...new Set(dispatchedKeys)].sort();
  const serverEnglish = new Set(
    translationKeys(serverEnUS as Record<string, unknown>),
  );
  const serverChinese = new Set(
    translationKeys(serverZhCN as Record<string, unknown>),
  );

  it('从每张报表和每列反查出下发的 key', () => {
    expect(dispatchedKeys.length).toBeGreaterThan(50);
    for (const { titleKey, columns } of REPORT_DEFINITIONS) {
      expect(uniqueKeys).toContain(titleKey);
      for (const { labelKey } of columns) expect(uniqueKeys).toContain(labelKey);
    }
  });

  it.each([
    ['客户端中文', chinese],
    ['客户端英文', english],
    ['服务端中文', serverChinese],
    ['服务端英文', serverEnglish],
  ] as const)('%s 逐键覆盖所有下发的报表标题与列名', (locale, written) => {
    const missing = uniqueKeys.filter((key) => !written.has(key));
    expect(missing, `${locale} 缺词条：${missing.join(', ')}`).toEqual([]);
  });

  /** 报表目录里的「采3 / S5」是调研编号，不是业务名称；进了词条就会显示在标题上。 */
  const catalogPrefix = /^(?:[\u4e00-\u9fa5]{1,2}|[A-Z])\d+\s/u;

  it.each([
    ['客户端中文', zhCN],
    ['客户端英文', enUS],
    ['服务端中文', serverZhCN],
    ['服务端英文', serverEnUS],
  ] as const)('%s 的词条值不带报表目录编号前缀', (locale, copy) => {
    const values = translationValues(copy);
    expect(values.length, `${locale} 的词条值集合不能为空`).toBeGreaterThan(100);
    const numbered = values.filter((value) => catalogPrefix.test(value));
    expect(numbered, `${locale} 带编号前缀：${numbered.join(' | ')}`).toEqual([]);
  });
});

describe('表单错误出口守门', () => {
  const pagesDirectory = path.resolve(import.meta.dirname, '../../client/pages');
  /** `new Error(t('…'))`、`new Error(ruleMessage(…))` 这类包裹让 FormDialog 只看到普通 Error。 */
  const wrappedTranslation =
    /\bnew\s+Error\(\s*(?:t|ruleMessage|\w*(?:ErrorText|Message|message))\s*\(/u;

  it('client/pages 里不把翻好的消息包成普通 Error', () => {
    const offenders = sourceFiles(pagesDirectory).flatMap((file) =>
      wrappedTranslation.test(fs.readFileSync(file, 'utf8'))
        ? [path.relative(pagesDirectory, file)]
        : [],
    );
    expect(offenders).toEqual([]);
  });
});
