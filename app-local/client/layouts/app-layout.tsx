import { useClientApplication } from '@nocobase/app-client';
import { useSyncServerLocale } from '@nocobase/app-plugin-i18n/client';
import {
  createElement, useEffect, useMemo, useRef, type ReactElement,
} from 'react';
import type { AppClientRegisteredRoute } from '@nocobase/app-client/plugins';
import { Outlet, useLocation } from 'react-router';

import { BrandWatermark } from '#components/brand-watermark';
import { Breadcrumbs } from '#components/breadcrumbs';
import { CommandPalette } from '#components/command-palette';

import { RouteTreeProvider } from '../routing/route-context.js';
import { RouteLeaveBoundary } from '../routing/route-leave-boundary.js';

import { PageBreadcrumbProvider } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { LayoutHeader } from './components/layout-header.js';
import {
  AppSidebar,
  AppSidebarProvider,
  AppSidebarToggle,
} from './components/app-sidebar.js';
import { NavigationMenu } from './components/navigation-menu.js';
import { HeaderActions } from './components/header-actions.js';
import { AppSidebarFooter } from './components/sidebar-footer.js';
import {
  matchRouteTree,
  selectedNavigationIdFrom,
  useRouteNavigation,
} from '../routing/route-navigation.js';
import { extensionOverlayToken } from './extension-overlay.js';

export interface AppLayoutProps {
  readonly routes: readonly AppClientRegisteredRoute[];
}

export function AppLayout({ routes }: AppLayoutProps): ReactElement {
  // The browser decides what it renders; this tells the server the same language so its messages match.
  useSyncServerLocale();

  const app = useClientApplication();
  // 扩展追加的浮层只在开发构建里登记（见 `client/extensions/development-extensions.ts`）。
  // 用 createElement 而不是在渲染里造组件标签：布局自己不认识这段 UI，也不静态引入它的代码。
  const overlay = app.container.has(extensionOverlayToken)
    ? createElement(app.container.resolve(extensionOverlayToken))
    : null;
  const { t } = useTranslation();
  const { items: menuItems, denied, loading } = useRouteNavigation(routes);
  const access = useMemo(() => ({ denied, loading }), [denied, loading]);
  const pathname = useLocation().pathname;
  // 选中态单独记忆化：路由不变时复用菜单树和匹配结果，滚动、resize 等无关渲染不再重建导航。
  const matches = useMemo(
    () => matchRouteTree(routes, pathname),
    [routes, pathname],
  );
  const selectedKey = selectedNavigationIdFrom(menuItems, matches, pathname);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const previousPathRef = useRef(pathname);
  // 真正滚页面的是下面这层 div，不是 window，也不是 main（它 overflow-hidden）。
  // 换页时才归零；查询变化与子路由浮层的开关保留用户已经滚到的位置。
  useEffect(() => {
    const before = previousPathRef.current;
    previousPathRef.current = pathname;
    if (before === pathname) return;
    const overlay =
      pathname.startsWith(`${before}/`) ||
      (before.startsWith(`${pathname}/`) && pathname !== '/');
    if (overlay) return;
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [pathname]);
  const navigationLabel = t('navigation.label', {
    defaultValue: 'Application navigation',
  });

  return (
    // The shell owns the business route tree used by its pages and navigation.
    <RouteTreeProvider routes={routes} access={access}>
      <PageBreadcrumbProvider>
        <AppSidebarProvider>
          {/* Standard skip link: hidden until focused, first stop in the tab order, jumps past the navigation. */}
          <a
            href='#app-main'
            onClick={() => mainRef.current?.focus()}
            className='sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:ring-2 focus:ring-ring'
          >
            {t('navigation.skipToMain', {
              defaultValue: 'Skip to main content',
            })}
          </a>
          <AppSidebar label={navigationLabel} footer={<AppSidebarFooter />}>
            <NavigationMenu
              items={menuItems}
              label={navigationLabel}
              selectedKey={selectedKey}
            />
          </AppSidebar>
          <div className='flex min-w-0 flex-1 flex-col'>
            <LayoutHeader className='sticky top-0 z-40 justify-between'>
              <div className='flex min-w-0 items-center gap-3'>
                <AppSidebarToggle />
                <div className='h-5 w-px shrink-0 bg-border' />
                {/* The current page's trail: the route tree's, or the one the page declares (`usePageBreadcrumb`). */}
                <Breadcrumbs denied={denied} />
              </div>
              <HeaderActions />
            </LayoutHeader>
            <main
              ref={mainRef}
              id='app-main'
              tabIndex={-1}
              className='app-brand-surface relative isolate min-w-0 flex-1 overflow-hidden outline-none'
            >
              <BrandWatermark className='-z-10' />
              {/* main only positions; the page scrolls in here, so a child page layer laid over main is neither
            moved by the page's scrolling nor stretched by its height. */}
              <div ref={scrollRef} data-testid='app-main-scroll' className='h-full overflow-y-auto'>
                <RouteLeaveBoundary hidden={loading}>
                  <Outlet />
                </RouteLeaveBoundary>
              </div>
            </main>
          </div>
        </AppSidebarProvider>
        <CommandPalette routes={routes} />
        {overlay ? (
          <div className='fixed bottom-4 right-4 z-50 print:hidden'>{overlay}</div>
        ) : null}
      </PageBreadcrumbProvider>
    </RouteTreeProvider>
  );
}
