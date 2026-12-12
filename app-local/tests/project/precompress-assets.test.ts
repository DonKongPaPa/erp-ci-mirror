// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { precompressAssets } from '../../vite.config';

let root: string;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'precompress-assets-'));
  await writeFile(path.join(root, 'index-abc.js'), 'const answer = 42;\n');
  await writeFile(path.join(root, 'index-abc.css'), 'body{color:red}\n');
  await writeFile(path.join(root, 'logo.png'), Buffer.from([137, 80, 78, 71, 0, 0]));
  const nested = path.join(root, 'locales');
  await mkdir(nested);
  await writeFile(path.join(nested, 'en-US.js'), 'export const hi = "hi";\n');
});

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

/**
 * The build has to leave `.br`/`.gz` siblings next to the originals: the runtime cannot compress on every request,
 * and a CDN or a reverse proxy must be able to pick the precompressed variant by name.
 */
describe('precompressed static assets', () => {
  it('writes verifiable brotli and gzip siblings for every text asset, recursively', async () => {
    const result = await precompressAssets(root);
    expect(result.count).toBe(3);

    for (const file of [
      'index-abc.js',
      'index-abc.css',
      path.join('locales', 'en-US.js'),
    ]) {
      const original = await readFile(path.join(root, file));
      expect(brotliDecompressSync(await readFile(path.join(root, `${file}.br`)))).toEqual(original);
      expect(gunzipSync(await readFile(path.join(root, `${file}.gz`)))).toEqual(original);
    }

    // Binary assets are already compressed; generating siblings for them wastes build time and disk.
    await expect(stat(path.join(root, 'logo.png.br'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('is idempotent and tolerates a missing assets directory', async () => {
    expect((await precompressAssets(root)).count).toBe(3);
    expect((await precompressAssets(path.join(root, 'does-not-exist'))).count).toBe(0);
  });
});
