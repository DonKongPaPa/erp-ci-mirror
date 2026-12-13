import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import applicationRoutes from '../../client/routes.js';

/**
 * react-router 的路由树只在父元素的 `<Outlet />` 处渲染子路由：父页面不画 Outlet，
 * 子页面的地址能变、页面却出不来（报价单编辑页与更正申请详情就是这样丢的）。
 * 这份守门直接读应用注册的路由配置，逐个核对「有子路由、自己又是页面」的父路由 ——
 * 它的页面组件（或它渲染的共享版式）里必须有一处 `<Outlet />`。以源码为准，不以某条
 * 用例绿为准；新增这类父路由时不必再记名单。
 */

const APP_ROOT = path.resolve(import.meta.dirname, '../..');

/** vitest 把页面组件以 Vite 模块路径交给路由配置；从 loader 的源码里取那个路径。 */
function modulePathOf(loader: unknown): string | undefined {
  const source = String(loader);
  const match =
    source.match(/__vite_ssr_dynamic_import__\(\s*['"]([^'"]+)['"]\s*\)/u) ??
    source.match(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/u);
  return match?.[1];
}

const isFile = (candidate: string): boolean => {
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
};

/** Vite 的模块路径以 app-local 为根（`/client/...`）。只查本应用自己的页面。 */
function clientFileOf(modulePath: string): string | undefined {
  if (!modulePath.startsWith('/client/')) return undefined;
  const file = path.join(APP_ROOT, modulePath.slice(1));
  return isFile(file) ? file : undefined;
}

const ALIASES: Readonly<Record<string, string>> = {
  '#components/': 'client/components/',
  '#hooks/': 'client/hooks/',
  '#lib/': 'client/lib/',
  '#extensions/': 'client/extensions/',
  '#pages/': 'client/pages/',
};

function resolveModule(specifier: string, fromFile: string): string | undefined {
  let base: string;
  if (specifier.startsWith('.')) base = path.resolve(path.dirname(fromFile), specifier);
  else {
    const alias = Object.entries(ALIASES).find(([prefix]) => specifier.startsWith(prefix));
    if (!alias) return undefined;
    base = path.join(APP_ROOT, alias[1], specifier.slice(alias[0].length));
  }
  const stem = base.replace(/\.jsx?$/u, '');
  for (const candidate of [
    stem,
    `${stem}.tsx`,
    `${stem}.ts`,
    path.join(stem, 'index.tsx'),
    path.join(stem, 'index.ts'),
  ])
    if (isFile(candidate)) return candidate;
  return undefined;
}

/** 组件文件里某个 JSX 标签来自哪条 import；支持命名、别名与默认导入。 */
function importSourceOf(source: string, name: string): string | undefined {
  for (const match of source.matchAll(
    /import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/gu,
  )) {
    const binding = match[1]
      .split(',')
      .map((part) => part.trim())
      .find((part) => part === name || part.endsWith(` as ${name}`));
    if (binding) return match[2];
  }
  const defaultImport = source.match(
    new RegExp(`import\\s+${name}\\s+from\\s+['"]([^'"]+)['"]`, 'u'),
  );
  return defaultImport?.[1];
}

/**
 * 页面组件自己画了 Outlet，或者它把内容交给一个共享版式（如 OrderDetailPage、
 * FinanceListPage），由那个版式画 Outlet —— 都算管住了。顺着该文件里真正用到的
 * JSX 标签找 import，避免把「导入了但没渲染」的组件算进来。
 */
function rendersOutlet(file: string, seen = new Set<string>(), depth = 0): boolean {
  if (seen.has(file)) return false;
  seen.add(file);
  const source = readFileSync(file, 'utf8');
  if (/<Outlet\b/u.test(source)) return true;
  if (depth >= 4) return false;
  // 只是转发 default 的薄壳（`export { X as default } from './x'`）：看被转发的那一页。
  const forwarded = source.match(
    /export\s*\{[^}]*\bdefault\b[^}]*\}\s*from\s*['"]([^'"]+)['"]/u,
  );
  if (forwarded) {
    const resolved = resolveModule(forwarded[1], file);
    if (resolved && rendersOutlet(resolved, seen, depth + 1)) return true;
  }
  const jsxNames = new Set(
    [...source.matchAll(/<([A-Z][A-Za-z0-9_]*)\b/gu)].map((match) => match[1]),
  );
  for (const name of jsxNames) {
    const specifier = importSourceOf(source, name);
    if (!specifier) continue;
    const resolved = resolveModule(specifier, file);
    if (resolved && rendersOutlet(resolved, seen, depth + 1)) return true;
  }
  return false;
}

interface ParentRoute {
  readonly name: string;
  readonly file: string;
}

function parentRoutesWithOutlets(): {
  readonly parents: readonly ParentRoute[];
  readonly missing: readonly ParentRoute[];
} {
  const parents: ParentRoute[] = [];
  const missing: ParentRoute[] = [];
  const walk = (routes: readonly any[]): void => {
    for (const route of routes) {
      if (route.componentLoader && route.children?.length) {
        const modulePath = modulePathOf(route.componentLoader);
        const file = modulePath ? clientFileOf(modulePath) : undefined;
        const childModules = route.children
          .filter((child: any) => child.componentLoader)
          .map((child: any) => modulePathOf(child.componentLoader));
        // 子路由与父路由指向同一个组件模块时，它只是给页面一个地址（页面用 useParams
        // 读那一段），不会作为独立页面挂载：通知模板就是这样，路由里有注释。
        const addressOnly =
          childModules.length > 0 && childModules.every((child) => child === modulePath);
        // 插件自带的页面（例如 AI 模块）由插件自己保证；本应用注册的页面必须核对。
        if (file && !addressOnly) {
          const parent = { name: route.name, file };
          parents.push(parent);
          if (!rendersOutlet(file)) missing.push(parent);
        }
      }
      if (route.children) walk(route.children);
    }
  };
  for (const contribution of applicationRoutes) walk(contribution.routes);
  return { parents, missing };
}

describe('有子路由的父页面必须渲染 Outlet（守门）', () => {
  it('每个带子路由的父页面都有可达的 <Outlet />，报价单与更正申请在核对范围内', () => {
    const { parents, missing } = parentRoutesWithOutlets();
    // 路由配置读不到（loader 形状变了 / 没有扫到父路由）时立刻红，避免空集合恒绿。
    expect(parents.length, '应当扫到本应用注册的父路由').toBeGreaterThan(40);
    expect(
      parents.map((parent) => parent.name),
      '报价单详情与更正申请列表是这条规则的当事页，必须在核对范围内',
    ).toEqual(expect.arrayContaining(['quotation', 'documentCorrections']));
    expect(
      missing.map((parent) => `${parent.name}（${path.relative(APP_ROOT, parent.file)}）`),
      '这些父路由有子路由，但页面组件里没有任何可达的 <Outlet />：子页面地址会变、页面出不来',
    ).toEqual([]);
  });
});
