// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Context } from 'hono';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  createCompressedAssetsMiddleware,
  pickAssetEncoding,
} from '../../server/compressed-assets';

let outer: string;
let root: string;
let assets: string;
let raw: Buffer;
let br: Buffer;
let gz: Buffer;

beforeAll(async () => {
  outer = await mkdtemp(path.join(tmpdir(), 'compressed-assets-'));
  root = path.join(outer, 'client');
  assets = path.join(root, 'assets');
  await mkdir(assets, { recursive: true });
  raw = Buffer.from('const answer = 42;\n');
  const { brotliCompressSync, gzipSync } = await import('node:zlib');
  br = brotliCompressSync(raw);
  gz = gzipSync(raw);
  await writeFile(path.join(assets, 'index-abc.js'), raw);
  await writeFile(path.join(assets, 'index-abc.js.br'), br);
  await writeFile(path.join(assets, 'index-abc.js.gz'), gz);
  await writeFile(path.join(assets, 'secret.txt'), 'do not serve');
  // A traversal from /assets must not reach this sibling of the client root.
  await writeFile(path.join(outer, 'leak.js.br'), br);
});

afterAll(async () => {
  if (outer) await rm(outer, { recursive: true, force: true });
});

/** The middleware uses only req.url / req.method / req.header; a plain object keeps the assertion on raw bytes. */
function context(
  url: string,
  headers: Readonly<Record<string, string>>,
  method = 'GET',
): Context {
  const lower = Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );
  return {
    req: {
      url,
      method,
      header: (name: string) => lower[name.toLowerCase()],
    },
  } as unknown as Context;
}

const bytes = async (response: Response): Promise<Buffer> =>
  Buffer.from(await response.arrayBuffer());

describe('Accept-Encoding negotiation for built assets', () => {
  it('prefers brotli, falls back to gzip, and ignores disabled/codings it cannot serve', () => {
    expect(pickAssetEncoding('gzip, deflate, br')).toBe('br');
    expect(pickAssetEncoding('br;q=0, gzip;q=1')).toBe('gzip');
    expect(pickAssetEncoding('br;q=0.5, gzip;q=1')).toBe('gzip');
    expect(pickAssetEncoding('gzip')).toBe('gzip');
    expect(pickAssetEncoding('deflate')).toBeNull();
    expect(pickAssetEncoding('br;q=0, gzip;q=0')).toBeNull();
    expect(pickAssetEncoding(undefined)).toBeNull();
  });

  it('serves the brotli sibling with encoding, vary and a strong ETag', async () => {
    const middleware = createCompressedAssetsMiddleware({ rootDir: root });
    const next = vi.fn();
    const response = await middleware(
      context('/assets/index-abc.js', { 'accept-encoding': 'gzip, deflate, br' }),
      next,
    );

    expect(next).not.toHaveBeenCalled();
    expect(response).toBeInstanceOf(Response);
    expect(response?.status).toBe(200);
    expect(response?.headers.get('content-encoding')).toBe('br');
    expect(response?.headers.get('vary')).toBe('Accept-Encoding');
    expect(response?.headers.get('etag')).toMatch(/^"[0-9a-f]+-[0-9a-f]+"$/);
    expect(response?.headers.get('content-type')).toMatch(/javascript/);
    expect(await bytes(response as Response)).toEqual(br);
  });

  it('uses gzip when the client does not accept brotli, and falls through without a compressed sibling', async () => {
    const middleware = createCompressedAssetsMiddleware({ rootDir: root });

    const gzipResponse = await middleware(
      context('/assets/index-abc.js', { 'accept-encoding': 'gzip' }),
      vi.fn(),
    );
    expect(gzipResponse?.headers.get('content-encoding')).toBe('gzip');
    expect(await bytes(gzipResponse as Response)).toEqual(gz);

    const plainNext = vi.fn();
    const plain = await middleware(context('/assets/index-abc.js', {}), plainNext);
    expect(plain).toBeUndefined();
    expect(plainNext).toHaveBeenCalledTimes(1);

    const missingNext = vi.fn();
    const missing = await middleware(
      context('/assets/secret.txt', { 'accept-encoding': 'br' }),
      missingNext,
    );
    expect(missing).toBeUndefined();
    expect(missingNext).toHaveBeenCalledTimes(1);
  });

  it('honours the mount path, conditional requests, HEAD, and rejects path escapes', async () => {
    const escapeOnly = createCompressedAssetsMiddleware({ rootDir: root });
    const escapeNext = vi.fn();
    const outside = await escapeOnly(
      context('/assets/../../leak.js', { 'accept-encoding': 'br' }),
      escapeNext,
    );
    expect(outside).toBeUndefined();
    expect(escapeNext).toHaveBeenCalledTimes(1);

    const middleware = createCompressedAssetsMiddleware({ rootDir: root, basePath: '/main' });

    const mounted = await middleware(
      context('/main/assets/index-abc.js', { 'accept-encoding': 'br' }),
      vi.fn(),
    );
    expect(mounted?.headers.get('content-encoding')).toBe('br');

    const etag = mounted?.headers.get('etag') as string;
    const notModified = await middleware(
      context('/main/assets/index-abc.js', {
        'accept-encoding': 'br',
        'if-none-match': etag,
      }),
      vi.fn(),
    );
    expect(notModified?.status).toBe(304);
    expect(notModified?.headers.get('content-encoding')).toBe('br');
    expect((await bytes(notModified as Response)).length).toBe(0);

    const head = await middleware(
      context('/main/assets/index-abc.js', { 'accept-encoding': 'br' }, 'HEAD'),
      vi.fn(),
    );
    expect(head?.status).toBe(200);
    expect((await bytes(head as Response)).length).toBe(0);
    expect(head?.headers.get('content-length')).toBeNull();
  });
});
