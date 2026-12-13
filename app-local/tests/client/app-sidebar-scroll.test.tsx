import type { AppClientRegisteredRoute } from '@nocobase/app-client/plugins';
import { renderWithApp } from '@nocobase/app-testing/client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppSidebarFooter } from '../../client/layouts/components/sidebar-footer.js';
import {
  AppSidebar,
  AppSidebarProvider,
  AppSidebarToggle,
} from '../../client/layouts/components/app-sidebar.js';
import { NavigationMenu } from '../../client/layouts/components/navigation-menu.js';
import {
  createAppSidebarPreferenceStore,
  SidebarPreferenceProvider,
} from '../../client/layouts/use-sidebar-preference.js';
import { routeKey } from '../../client/routing/route-navigation.js';
import packageMetadata from '../../package.json' with { type: 'json' };
import enUS from '../../client/locales/en-US.js';

/**
 * The shell's navigation column must scroll itself: the footer stays in its own row at the bottom of the sidebar,
 * and a short viewport scrolls the entries inside the navigation instead of squeezing them under the footer.
 * jsdom has no layout, so this pins the structure and the overflow classes; the real heights are measured in the
 * browser (see the pull request: 1280x720, 1366x768, 1280x720@150, 1440x900, 1847x1000 and 375x812).
 */
const sidebarPreference = createAppSidebarPreferenceStore('/main');

function page(name: string): AppClientRegisteredRoute {
  return {
    id: name,
    name,
    path: `/${name}`,
    packageName: 'test',
    source: 'application',
    auth: 'required',
    navigation: { title: name },
    componentLoader: async () => ({ default: () => null }),
  };
}

const items = [
  { route: page('Home'), children: [] },
  {
    route: { ...page('Settings'), componentLoader: undefined },
    children: [{ route: page('Users'), children: [] }],
  },
];

function shell(selectedKey = routeKey(page('Home'))) {
  return (
    <SidebarPreferenceProvider value={sidebarPreference}>
      <AppSidebarProvider>
        <AppSidebar footer={<AppSidebarFooter />} label='Navigation'>
          <NavigationMenu
            items={items}
            label='Menu'
            selectedKey={selectedKey}
          />
        </AppSidebar>
        <AppSidebarToggle />
      </AppSidebarProvider>
    </SidebarPreferenceProvider>
  );
}

async function renderShell(selectedKey?: string) {
  await renderWithApp(shell(selectedKey), {
    namespace: packageMetadata.name,
    namespaces: {
      [packageMetadata.name]: enUS,
      test: { Home: 'Home', Settings: 'Settings', Users: 'Users' },
    },
  });
}

function parts() {
  const content = document.querySelector<HTMLElement>(
    '[data-slot="sidebar-content"]',
  );
  const nav = content?.querySelector<HTMLElement>('nav') ?? null;
  const footer = document.querySelector<HTMLElement>(
    '[data-slot="sidebar-footer"]',
  );
  return { content, nav, footer };
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('sidebar navigation scrolling', () => {
  it('scrolls the navigation inside its column and keeps the footer in its own row', async () => {
    await renderShell();
    const { content, nav, footer } = parts();
    expect(content).not.toBeNull();
    expect(nav).not.toBeNull();
    expect(footer).not.toBeNull();
    // The navigation is the scroller; the content box only clips it above the footer.
    expect(content).toHaveClass('overflow-hidden');
    expect(nav).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto');
    // The footer is a sibling after the navigation column, shrinking to its content, so it cannot sit over the menu.
    expect(content?.nextElementSibling).toBe(footer);
    expect(nav?.contains(footer)).toBe(false);
    expect(footer).toHaveClass('shrink-0');
  });

  it('keeps the same structure in the collapsed icon rail', async () => {
    localStorage.setItem('nocobase:sidebar:collapsed:app:/main', 'true');
    await renderShell();
    const { content, nav, footer } = parts();
    expect(content).toHaveClass('overflow-hidden');
    expect(nav).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto');
    expect(content?.nextElementSibling).toBe(footer);
  });

  it('scrolls the phone drawer navigation above its footer', async () => {
    vi.stubGlobal('innerWidth', 375);
    const user = userEvent.setup();
    await renderShell();
    await user.click(
      await screen.findByRole('button', { name: 'Open navigation' }),
    );
    const sheet = await screen.findByRole('dialog', { name: 'Navigation' });
    const content = sheet.querySelector<HTMLElement>(
      '[data-slot="sidebar-content"]',
    );
    const nav = content?.querySelector<HTMLElement>('nav') ?? null;
    const footer = sheet.querySelector<HTMLElement>(
      '[data-slot="sidebar-footer"]',
    );
    expect(content).not.toBeNull();
    expect(nav).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto');
    expect(content).toHaveClass('overflow-hidden');
    expect(content?.nextElementSibling).toBe(footer);
    expect(within(sheet).getByRole('link', { name: 'Home' })).toBeVisible();
  });

  it('decides the compact menu from the navigation scroller, not the clipped content box', async () => {
    const originalClient = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'clientHeight',
    );
    const originalScroll = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'scrollHeight',
    );
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get() {
        const element = this as HTMLElement;
        return element.classList.contains('app-navigation') ||
          element.tagName === 'NAV'
          ? 100
          : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get() {
        const element = this as HTMLElement;
        // The content box only clips; the nav is what overflows. A compact menu that trusted the
        // clipped box would open the selected group and push the footer down instead of scrolling.
        if (element.classList.contains('app-navigation')) return 100;
        if (element.tagName === 'NAV') return 320;
        return 0;
      },
    });
    try {
      await renderShell(routeKey(page('Users')));
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: 'Reset navigation' }),
        ).toBeVisible(),
      );
      expect(screen.getByRole('button', { name: 'Settings' })).toHaveAttribute(
        'aria-expanded',
        'false',
      );
    } finally {
      if (originalClient)
        Object.defineProperty(
          HTMLElement.prototype,
          'clientHeight',
          originalClient,
        );
      if (originalScroll)
        Object.defineProperty(
          HTMLElement.prototype,
          'scrollHeight',
          originalScroll,
        );
    }
  });
});
