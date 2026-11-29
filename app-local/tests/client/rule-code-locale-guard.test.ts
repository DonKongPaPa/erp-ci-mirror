import { describe, expect, it } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';
import { ruleCodeLists } from './rule-code-registry.js';

const REGISTER_HINT =
  '新增规则码清单要挂到 tests/client/rule-code-registry.ts 的登记处（ruleCodeLists 加一行），否则这张清单不会被守到。';

const languages = [
  ['zh-CN', zhCN],
  ['en-US', enUS],
] as const;

function valueAt(
  locale: Record<string, unknown>,
  key: string,
): string | undefined {
  const found = key
    .split('.')
    .reduce<unknown>(
      (value, part) =>
        value !== null && typeof value === 'object'
          ? (value as Record<string, unknown>)[part]
          : undefined,
      locale,
    );
  return typeof found === 'string' ? found : undefined;
}

describe('规则码 × 两种语言词条守门', () => {
  it('登记处挂着清单，避免扫描变成空跑', () => {
    const total = ruleCodeLists.reduce(
      (sum, list) => sum + list.codes.length,
      0,
    );
    if (ruleCodeLists.length < 4 || total <= 30) {
      throw new Error(
        `${REGISTER_HINT}（当前挂了 ${ruleCodeLists.length} 张清单、${total} 个码）`,
      );
    }
  });

  for (const list of ruleCodeLists) {
    it(`${list.name}：每个码在 zh-CN / en-US 都有非空、非原码的词条`, () => {
      if (list.codes.length === 0) {
        throw new Error(`${REGISTER_HINT}（${list.name} 一张码都没有）`);
      }

      const problems: string[] = [];
      for (const code of list.codes) {
        let key: string;
        try {
          key = list.keyOf(code);
        } catch (error) {
          problems.push(`${code}: 取词条函数没认出这个码（${String(error)}）`);
          continue;
        }
        for (const [language, locale] of languages) {
          const value = valueAt(locale as Record<string, unknown>, key);
          if (value === undefined) {
            problems.push(`${code} / ${language}: 缺少词条 ${key}`);
            continue;
          }
          if (value.trim() === '') {
            problems.push(`${code} / ${language}: 词条 ${key} 是空字符串`);
            continue;
          }
          if (value === code || value.includes(code)) {
            problems.push(
              `${code} / ${language}: 词条 ${key} 把原始规则码端给用户（${value}）`,
            );
            continue;
          }
          if (value === key) {
            problems.push(`${code} / ${language}: 词条回退成键 ${key}`);
            continue;
          }
          if (/rule violated/iu.test(value)) {
            problems.push(`${code} / ${language}: 词条是英文原文（${value}）`);
          }
        }
      }
      if (problems.length > 0) problems.push(REGISTER_HINT);
      expect(problems).toEqual([]);
    });
  }
});
