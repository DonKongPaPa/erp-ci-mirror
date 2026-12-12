import { I18nRuntime } from '@nocobase/i18n';
import { I18nProvider } from '@nocobase/i18n/client';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';

import { AppBrand } from '../../client/layouts/components/app-brand.tsx';
import locales from '../../client/locales/index.js';

async function i18n(): Promise<I18nRuntime> {
  const runtime = new I18nRuntime({
    applicationNamespace: 'app',
    defaultLocale: 'en-US',
    locales: ['en-US', 'zh-CN'],
  });
  runtime.registerApplicationNamespace('app', locales);
  await runtime.init('en-US');
  return runtime;
}

async function renderBrand(compact: boolean) {
  const runtime = await i18n();
  return render(
    <I18nProvider runtime={runtime}>
      <MemoryRouter>
        <AppBrand compact={compact} />
      </MemoryRouter>
    </I18nProvider>,
  );
}

function variant(
  images: NodeListOf<HTMLImageElement>,
  srcSuffix: string,
): HTMLImageElement {
  const found = Array.from(images).find((img) =>
    img.getAttribute('src')?.includes(srcSuffix),
  );
  if (!found) {
    throw new Error(`No image with src containing ${srcSuffix}`);
  }
  return found;
}

/**
 * The app theme is a class on <html>, set by `client/theme/theme-preferences.ts:46-48`
 * from the user's light/dark/system choice — not an OS `prefers-color-scheme` media
 * query. A `<source media>` reads the OS setting and cannot see that class, so with a
 * light app on a dark OS it loads the white logo onto the white sidebar: invisible.
 * Keep both <img>s in the DOM and let Tailwind's `dark:` variants switch on the class.
 * The cost is that both files download (~12 KB each); a visible logo is worth it.
 */
describe('brand images', () => {
  it.each<[boolean, string, number, number]>([
    [true, 'logo-mark', 72, 63],
    [false, 'logo', 386, 64],
  ])(
    'renders both class-driven variants with intrinsic size (compact=%s)',
    async (compact, name, width, height) => {
      const { container } = await renderBrand(compact);

      // The browser cannot pick a source by OS preference: the theme is a class.
      expect(container.querySelector('picture')).toBeNull();
      expect(container.innerHTML).not.toContain('prefers-color-scheme');

      const images = container.querySelectorAll('img');
      expect(images).toHaveLength(2);

      const light = variant(images, `${name}.png`);
      const dark = variant(images, `${name}-dark.png`);

      // Light: shown by default, hidden only when html carries `dark`.
      expect(light.classList.contains('dark:hidden')).toBe(true);
      expect(light.classList.contains('hidden')).toBe(false);
      // Dark: hidden by default, shown only under html.dark.
      expect(dark.classList.contains('hidden')).toBe(true);
      expect(dark.classList.contains('dark:block')).toBe(true);

      for (const img of [light, dark]) {
        expect(Number(img.getAttribute('width'))).toBe(width);
        expect(Number(img.getAttribute('height'))).toBe(height);
      }
    },
  );
});
