import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const html = readFileSync(
  fileURLToPath(new URL('../../index.html', import.meta.url)),
  'utf8',
);

const scripts = [
  ...html.matchAll(/<script\s+[^>]*data-a11y-lang[^>]*>([\s\S]*?)<\/script>/giu),
];

/** Runs the shipped first-paint script against a fake browser storage. */
function firstPaintLang(
  entries: ReadonlyArray<readonly [string, string]>,
  pathname = '/',
): string {
  if (scripts.length !== 1) {
    throw new Error(`index.html should carry exactly one first-paint language script, found ${scripts.length}.`);
  }
  const storage = {
    length: entries.length,
    key: (index: number) => entries[index]?.[0] ?? null,
    getItem: (key: string) =>
      entries.find(([stored]) => stored === key)?.[1] ?? null,
  };
  const browser = {
    document: { documentElement: { lang: 'en-US' } },
    localStorage: storage,
    location: { pathname },
  };
  runInNewContext(scripts[0][1], browser);
  return browser.document.documentElement.lang;
}

describe('first-paint html lang in index.html', () => {
  it('applies the stored locale for the mounted base before the client starts', () => {
    expect(
      firstPaintLang([['nocobase.locale:/crm/', 'zh-CN']], '/crm/orders/new'),
    ).toBe('zh-CN');
    expect(firstPaintLang([['nocobase.locale:/', 'zh-CN']], '/')).toBe('zh-CN');
  });

  it('prefers the longest matching base when several apps share the origin', () => {
    expect(
      firstPaintLang(
        [
          ['nocobase.locale:/', 'en-US'],
          ['nocobase.locale:/crm/', 'zh-CN'],
        ],
        '/crm/settings/users',
      ),
    ).toBe('zh-CN');
  });

  it('keeps the server-provided lang when there is no usable stored locale', () => {
    expect(firstPaintLang([])).toBe('en-US');
    expect(firstPaintLang([['nocobase.locale:/', 'not a locale']])).toBe('en-US');
  });
});
