import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const themes = {
  default: readFileSync(
    fileURLToPath(
      new URL('../../client/theme/themes/default.css', import.meta.url),
    ),
    'utf8',
  ),
  compact: readFileSync(
    fileURLToPath(
      new URL('../../client/theme/themes/compact.css', import.meta.url),
    ),
    'utf8',
  ),
};

type Color = readonly [number, number, number];

function themeBlock(theme: keyof typeof themes, mode: 'light' | 'dark'): string {
  const css = themes[theme];
  if (mode === 'light') {
    const end = css.search(/^:root\.dark/mu);
    if (end === -1) throw new Error(`${theme}.css has no dark theme block.`);
    return css.slice(0, end);
  }
  const start = css.search(/^:root\.dark/mu);
  if (start === -1) throw new Error(`${theme}.css has no dark theme block.`);
  return css.slice(start);
}

/** Reads the token from the theme block, not from a literal copy in the test. */
function oklchToken(
  scope: string,
  name: string,
): { lightness: number; alpha: number } {
  const match = new RegExp(
    `--${name}:\\s*oklch\\(\\s*([\\d.]+)\\s+[\\d.]+\\s+[\\d.]+\\s*(?:/\\s*([\\d.]+)%\\s*)?\\)`,
    'u',
  ).exec(scope);
  if (!match) throw new Error(`Missing oklch token --${name}.`);
  return {
    lightness: Number(match[1]),
    alpha: match[2] === undefined ? 1 : Number(match[2]) / 100,
  };
}

const encode = (value: number): number =>
  value <= 0.0031308
    ? 12.92 * value
    : 1.055 * value ** (1 / 2.4) - 0.055;

/** Achromatic OKLCH: the three OKLab→linear-sRGB rows each sum to 1, so linear = L³. */
function srgb(lightness: number): Color {
  const encoded = encode(Math.min(1, Math.max(0, lightness)) ** 3);
  return [encoded, encoded, encoded];
}

/** CSS alpha compositing of a token over its surface, in encoded sRGB. */
function composite(foreground: Color, alpha: number, background: Color): Color {
  return foreground.map((value, index) =>
    value * alpha + background[index] * (1 - alpha),
  ) as unknown as Color;
}

function luminance(color: Color): number {
  const decode = (value: number): number =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  return (
    0.2126 * decode(color[0]) +
    0.7152 * decode(color[1]) +
    0.0722 * decode(color[2])
  );
}

function contrast(foreground: Color, background: Color): number {
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function surfaces(theme: keyof typeof themes, mode: 'light' | 'dark'): {
  page: Color;
  card: Color;
} {
  const scope = themeBlock(theme, mode);
  return {
    page: srgb(oklchToken(scope, 'background').lightness),
    card: srgb(oklchToken(scope, 'card').lightness),
  };
}

describe('input border contrast (WCAG 1.4.11)', () => {
  for (const theme of ['default', 'compact'] as const) {
    for (const mode of ['light', 'dark'] as const) {
      it(`${theme}/${mode} input border reaches 3:1 on both the page and a card`, () => {
        const scope = themeBlock(theme, mode);
        const input = oklchToken(scope, 'input');
        const { page, card } = surfaces(theme, mode);
        const overPage = composite(srgb(input.lightness), input.alpha, page);
        const overCard = composite(srgb(input.lightness), input.alpha, card);

        expect(contrast(overPage, page)).toBeGreaterThanOrEqual(3);
        expect(contrast(overCard, card)).toBeGreaterThanOrEqual(3);
      });
    }

    it(`${theme}/light generic border alpha is at least 80%`, () => {
      expect(
        oklchToken(themeBlock(theme, 'light'), 'border').alpha,
      ).toBeGreaterThanOrEqual(0.8);
    });
  }
});
