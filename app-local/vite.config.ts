import { createAppViteConfig } from '@nocobase/dev-config/vite/app';
import { loadAppVitePlugins } from '@nocobase/dev-config/vite/plugins';
import path from 'path';
import {
  createDevClientConfigPlugin,
  createDevProxy,
} from '@nocobase/app-cli/dev/proxy';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import type { ConfigEnv, UserConfig } from 'vite';

const numberFromEnv = (value: string | undefined): number | undefined => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

/**
 * 这个检出自用的 Vite 缓存目录：预构建的依赖与 vitest 的结果缓存都在里面。
 *
 * 隔离副本的 `app-local/node_modules` 链到主检出的那一份，Vite 默认的 `node_modules/.vite` 就成了共用的一份 ——
 * 哪个副本起了开发服务器，缓存被它整份换掉，主开发服务器内存里的版本哈希对不上磁盘，同一个包被加载两份，
 * 懒加载的页面全部「无法加载路由」（2026-11-25）。按检出的路径分开，互不覆盖；仍然落在被忽略的 `node_modules` 里，不入库。
 */
export const viteCacheDir = (root: string): string =>
  path.join(
    root,
    'node_modules',
    `.vite-${createHash('sha1').update(root).digest('hex').slice(0, 8)}`,
  );

/** Text assets only: binaries are already compressed and would only grow the deployment. */
const COMPRESSIBLE_EXTENSIONS = new Set([
  '.js',
  '.css',
  '.svg',
  '.json',
  '.txt',
  '.xml',
]);

async function filesUnder(dir: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await filesUnder(full)));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

/**
 * Write `.br`/`.gz` siblings next to each built text asset. The application server chooses the variant per request;
 * doing it at build time means no CPU cost on the hot path and a reverse proxy can serve the files directly.
 */
export async function precompressAssets(
  assetsDir: string,
): Promise<{ readonly count: number }> {
  if (!existsSync(assetsDir)) return { count: 0 };
  let count = 0;
  for (const file of await filesUnder(assetsDir)) {
    if (!COMPRESSIBLE_EXTENSIONS.has(path.extname(file))) continue;
    const raw = readFileSync(file);
    writeFileSync(
      `${file}.br`,
      brotliCompressSync(raw, {
        params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
      }),
    );
    writeFileSync(`${file}.gz`, gzipSync(raw, { level: 9 }));
    count += 1;
  }
  return { count };
}

/**
 * Vendor families the shell loads on every page. Named chunks let the browser reuse them across application releases;
 * page-level vendors (echarts, mermaid, …) already arrive through lazy routes and stay out of this map.
 * The regex matches the inner `node_modules/<name>/` of pnpm's virtual store as well as a flat install.
 */
export function vendorManualChunks(id: string): string | undefined {
  const moduleId = id.replace(/\\/g, '/');
  if (!moduleId.includes('/node_modules/')) return undefined;
  if (/\/node_modules\/@base-ui\/react\//.test(moduleId)) return 'vendor-base-ui';
  if (/\/node_modules\/(?:react|react-dom|scheduler)\//.test(moduleId))
    return 'vendor-react';
  if (/\/node_modules\/(?:react-router|react-router-dom|@remix-run\/router)\//.test(moduleId))
    return 'vendor-router';
  if (/\/node_modules\/(?:i18next|react-i18next|intl-messageformat|@formatjs)\//.test(moduleId))
    return 'vendor-i18n';
  if (/\/node_modules\/@tanstack\/react-table\//.test(moduleId))
    return 'vendor-table';
  return undefined;
}

// https://vite.dev/config/
export default createAppViteConfig(async (environment) => {
  const command = environment.command;
  // Configuration is loaded by the application runtime. Vite should only
  // consume the environment explicitly supplied by the invoking process;
  // reading .env here would make the client and server use different paths.
  const env = process.env;
  // `pnpm dev` passes the mount path it resolved; the preset serves from it, and a build does not depend on one.
  const appBase = env.APP_BASE_PATH ?? '';
  const devClientConfig =
    command === 'serve'
      ? createDevClientConfigPlugin(appBase, env.PROXY_TARGET_URL)
      : undefined;
  const viteHmrHost = env.APP_VITE_HMR_HOST;
  const viteDevPort = numberFromEnv(env.APP_VITE_DEV_PORT) ?? 5173;
  const precompress =
    command === 'build'
      ? {
          name: 'precompress-static-assets',
          apply: 'build' as const,
          // The local config callback only receives ConfigEnv; build.lib lives in the resolved user config.
          // Rollup forces inlineDynamicImports for lib/iife, which is mutually exclusive with manualChunks —
          // asset-url-build.test.ts builds a lib/iife bundle to verify the production asset base.
          config: (config: UserConfig, configEnv: ConfigEnv) => {
            if (configEnv.command !== 'build' || config.build?.lib) return undefined;
            return {
              build: {
                rollupOptions: {
                  output: { manualChunks: vendorManualChunks },
                },
              },
            };
          },
          closeBundle: async () => {
            const { count } = await precompressAssets(
              path.join(__dirname, 'dist', 'client', 'assets'),
            );
            if (count > 0)
              console.log(`[precompress] wrote .br/.gz siblings for ${count} assets`);
          },
        }
      : undefined;

  return {
    root: __dirname,
    // 每个检出各一份缓存：隔离副本与本检出共用 node_modules，默认的缓存目录会互相覆盖（见上面的 viteCacheDir）。
    cacheDir: viteCacheDir(__dirname),
    ...(command === 'build' ? { base: env.CDN_BASE_URL?.trim() || './' } : {}),
    plugins: [
      ...(await loadAppVitePlugins({ appRoot: __dirname, environment })),
      ...(devClientConfig ? [devClientConfig] : []),
      ...(precompress ? [precompress] : []),
    ],
    server: {
      proxy:
        command === 'serve'
          ? createDevProxy(appBase, env.PROXY_TARGET_URL)
          : undefined,
      watch: {
        ignored: [
          '**/storage/**',
          // Vite only excludes dist/client automatically. The server build and
          // vendored packages also live in dist and can exhaust file watchers.
          // Scope this to the app so linked dependencies still receive HMR.
          (filePath: string) => {
            const relativePath = path.relative(__dirname, filePath);
            return (
              relativePath === 'dist' ||
              relativePath.startsWith(`dist${path.sep}`) ||
              relativePath === '.agents' ||
              relativePath.startsWith(`.agents${path.sep}`)
            );
          },
        ],
      },
      ...(command === 'serve'
        ? {
            hmr: {
              ...(viteHmrHost ? { host: viteHmrHost } : {}),
              clientPort: viteDevPort,
            },
          }
        : {}),
    },
    resolve: {
      // The framework packages below carry React contexts the application shell and plugin pages share: `useService`
      // (app-client), `useTranslation` (i18n) and `useCan` (authorization). pnpm may install more than one physical
      // copy of a package when peer dependencies resolve differently; resolving each from this application keeps a
      // page and the shell that renders it on the same context, or the page reads an absent one as if it were
      // rendered outside the shell (`useClientApplication() must be used inside AppClientRoot`).
      dedupe: [
        'react',
        'react-dom',
        'react-router',
        '@nocobase/app-client',
        '@nocobase/i18n',
        '@nocobase/app-plugin-authorization',
      ],
    },
  };
});
