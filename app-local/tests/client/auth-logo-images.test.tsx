import {
  TestI18nProvider,
  createTestI18nRuntime,
} from '@nocobase/i18n/testing';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.ts';
import LoginPage from '../../client/pages/auth/login.tsx';

vi.mock('@nocobase/app-plugin-authentication/client/actions', () => ({
  usePasswordLogin: () => ({ isPending: false, submit: vi.fn() }),
  usePasswordRegistration: () => ({ isPending: false, submit: vi.fn() }),
  usePasswordResetRequest: () => ({
    isPending: false,
    isSuccess: false,
    submit: vi.fn(),
  }),
}));

vi.mock('@nocobase/app-plugin-authentication/client', () => ({
  useSignUpAvailable: () => true,
  usePasswordResetCapability: () => ({
    data: { passwordResetAvailable: true },
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

const runtime = await createTestI18nRuntime({
  application: { namespace: 'app', resources: enUS },
});

function renderLogin() {
  return render(
    <TestI18nProvider runtime={runtime}>
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>
    </TestI18nProvider>,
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
 * query. Login renders before sign-in but after the client has applied the stored
 * class, so Tailwind's `dark:` variants work here too. A `<source media>` only sees
 * the OS setting, so a light app on a dark OS shows the white logo on a white field.
 * Keep both <img>s in the DOM and switch them with class-driven variants.
 */
describe('authentication page logo images', () => {
  it('renders two class-driven logo variants with intrinsic size', () => {
    const { container } = renderLogin();

    // The browser cannot pick a source by OS preference: the theme is a class.
    expect(container.querySelector('picture')).toBeNull();
    expect(container.innerHTML).not.toContain('prefers-color-scheme');

    const images = container.querySelectorAll('img');
    expect(images).toHaveLength(2);

    const light = variant(images, 'logo-mark.png');
    const dark = variant(images, 'logo-mark-dark.png');

    // Light: shown by default, hidden only when html carries `dark`.
    expect(light.classList.contains('dark:hidden')).toBe(true);
    expect(light.classList.contains('hidden')).toBe(false);
    // Dark: hidden by default, shown only under html.dark.
    expect(dark.classList.contains('hidden')).toBe(true);
    expect(dark.classList.contains('dark:block')).toBe(true);

    for (const img of [light, dark]) {
      expect(Number(img.getAttribute('width'))).toBeGreaterThan(0);
      expect(Number(img.getAttribute('height'))).toBeGreaterThan(0);
    }
  });
});
