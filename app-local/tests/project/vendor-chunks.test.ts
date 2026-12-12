// @vitest-environment node
import { copyFile, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build, resolveConfig } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { vendorManualChunks } from '../../vite.config';

const appRoot = path.resolve(import.meta.dirname, '../..');

afterEach(() => vi.unstubAllEnvs());

/**
 * The entry bundle carries the shell's vendors. Splitting them into named chunks makes the browser cache them across
 * application releases; the framework's locale-specific `chunkFileNames` must survive the merge (it keeps locale
 * chunks readable and avoids name collisions between plugins).
 */
describe('vendor chunk split in the production build', () => {
  it('adds a manualChunks function without replacing the framework chunk naming', async () => {
    const config = await resolveConfig(
      {
        configFile: path.join(appRoot, 'vite.config.ts'),
        root: appRoot,
        logLevel: 'silent',
      },
      'build',
    );

    const output = config.build.rollupOptions?.output;
    const outputs = Array.isArray(output) ? output : [output];
    const manualChunks = outputs.find((item) => item?.manualChunks)?.manualChunks;
    expect(typeof manualChunks).toBe('function');
    expect(outputs.some((item) => typeof item?.chunkFileNames === 'function')).toBe(true);
  });

  /**
   * Rollup forces `inlineDynamicImports` for a lib/iife bundle, which is mutually exclusive with `manualChunks`.
   * `asset-url-build.test.ts` is a real caller of that mode; asserting the config shape alone cannot catch this.
   */
  it('lets a lib/iife build complete without manualChunks', async () => {
    vi.stubEnv('APP_BASE_PATH', '/main');
    const root = await realpath(await mkdtemp(path.join(tmpdir(), 'vendor-chunks-lib-')));
    try {
      for (const file of ['vite.config.ts', 'package.json']) {
        await copyFile(path.join(appRoot, file), path.join(root, file));
      }
      await symlink(path.join(appRoot, 'node_modules'), path.join(root, 'node_modules'), 'junction');
      await writeFile(path.join(root, 'entry.js'), 'export const answer = 42;\n');

      const result = await build({
        root,
        configFile: path.join(root, 'vite.config.ts'),
        logLevel: 'silent',
        build: {
          write: false,
          lib: {
            entry: path.join(root, 'entry.js'),
            formats: ['iife'],
            name: 'VendorChunksLibFixture',
          },
        },
      });
      if ('on' in result) throw new Error('Expected a completed build');
      const bundles = Array.isArray(result) ? result : [result];
      const chunks = bundles.flatMap((bundle) => bundle.output).filter((item) => item.type === 'chunk');
      expect(chunks.length).toBeGreaterThan(0);
      expect(chunks.some((chunk) => chunk.type === 'chunk' && chunk.code.includes('42'))).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('groups only the five shell vendor families by pnpm module id', () => {
    const nm = '/repo/app-local/node_modules/.pnpm';
    const cases: ReadonlyArray<readonly [string, string | undefined]> = [
      [`${nm}/react@19.0.0/node_modules/react/index.js`, 'vendor-react'],
      [`${nm}/react-dom@19.0.0/node_modules/react-dom/client.js`, 'vendor-react'],
      [`${nm}/@base-ui+react@1.2.0/node_modules/@base-ui/react/select/index.js`, 'vendor-base-ui'],
      [`${nm}/react-router@7.0.0/node_modules/react-router/index.js`, 'vendor-router'],
      [`${nm}/i18next@25.0.0/node_modules/i18next/dist/index.js`, 'vendor-i18n'],
      [`${nm}/@tanstack+react-table@8.0.0/node_modules/@tanstack/react-table/dist/esm/index.js`, 'vendor-table'],
      ['/repo/app-local/client/pages/home/index.tsx', undefined],
      [`${nm}/lodash@4.17.21/node_modules/lodash/index.js`, undefined],
    ];
    for (const [id, expected] of cases) {
      expect(vendorManualChunks(id)).toBe(expected);
    }
  });
});
