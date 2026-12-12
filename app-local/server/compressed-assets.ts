import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

import type { Application } from '@nocobase/app-server/application';
import { defineHttpMiddleware } from '@nocobase/app-server/router';
import { contentTypeFor } from '@nocobase/app-server/spa';
import type { Context } from 'hono';

/**
 * Serving the precompressed sibling of a built asset.
 *
 * The framework's SPA asset route streams the original file with only cache-control/length/type/last-modified:
 * no `Accept-Encoding` negotiation and no ETag. That route lives in `@nocobase/app-server` and cannot be configured
 * from the application, so this is an application-level HTTP middleware (registered before every route in app.ts)
 * that answers only when a `.br`/`.gz` sibling exists and otherwise calls `next()`. node_modules is untouched.
 *
 * `vite.config.ts` writes the siblings at build time; there is no per-request compression here.
 */

const oneYearSeconds = 31_536_000;

/** Content codings this middleware can serve, in preference order when q-values tie. */
type AssetEncoding = 'br' | 'gzip';

export function pickAssetEncoding(value: string | undefined): AssetEncoding | null {
  if (!value) return null;
  const scores = new Map<string, number>();
  for (const part of value.split(',')) {
    const [token, ...parameters] = part.trim().split(';');
    const name = token?.trim().toLowerCase();
    if (!name) continue;
    const qParameter = parameters
      .map((parameter) => parameter.trim().toLowerCase())
      .find((parameter) => parameter.startsWith('q='));
    const parsed = qParameter === undefined ? 1 : Number(qParameter.slice(2));
    const q = Number.isFinite(parsed) ? Math.min(1, Math.max(0, parsed)) : 0;
    if (name === 'br' || name === 'gzip' || name === '*') {
      scores.set(name, Math.max(scores.get(name) ?? 0, q));
    }
  }
  const wildcard = scores.get('*') ?? 0;
  const brotli = scores.get('br') ?? wildcard;
  const gzip = scores.get('gzip') ?? wildcard;
  if (brotli <= 0 && gzip <= 0) return null;
  if (brotli <= 0) return 'gzip';
  if (gzip <= 0) return 'br';
  return brotli >= gzip ? 'br' : 'gzip';
}

export interface CompressedAssetsOptions {
  /** `dist/client`: the directory the SPA route serves assets from. */
  readonly rootDir: string;
  /** Mount path stripped before matching `/assets/<file>`. */
  readonly basePath?: string;
}

function normalizeBasePath(value: string | undefined): string {
  const trimmed = (value ?? '').replace(/^\/+|\/+$/g, '');
  return trimmed ? `/${trimmed}` : '';
}

/** Resolves a URL path under rootDir, rejecting traversal and malformed escapes. */
function resolveInsideRoot(rootDir: string, pathname: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  if (decoded.includes('\0')) return undefined;
  const filePath = path.resolve(rootDir, decoded.replace(/^\/+/, ''));
  const relative = path.relative(rootDir, filePath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return undefined;
  return filePath;
}

export function createCompressedAssetsMiddleware({
  rootDir,
  basePath = '',
}: CompressedAssetsOptions) {
  const mount = normalizeBasePath(basePath);
  return async (context: Context, next: () => Promise<unknown>): Promise<Response | undefined> => {
    const method = context.req.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      await next();
      return undefined;
    }

    const requestUrl = new URL(context.req.url, 'http://localhost');
    let pathname = requestUrl.pathname;
    if (mount && (pathname === mount || pathname.startsWith(`${mount}/`))) {
      pathname = pathname.slice(mount.length) || '/';
    }
    if (!pathname.startsWith('/assets/')) {
      await next();
      return undefined;
    }

    const encoding = pickAssetEncoding(context.req.header('accept-encoding'));
    if (!encoding) {
      await next();
      return undefined;
    }

    const filePath = resolveInsideRoot(rootDir, pathname);
    if (!filePath) {
      await next();
      return undefined;
    }
    const variant = `${filePath}.${encoding === 'br' ? 'br' : 'gz'}`;
    let stats;
    try {
      stats = await stat(variant);
    } catch {
      await next();
      return undefined;
    }
    if (!stats.isFile()) {
      await next();
      return undefined;
    }

    const etag = `"${stats.size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}"`;
    const headers = new Headers({
      'cache-control': `public, max-age=${oneYearSeconds}, immutable`,
      'content-encoding': encoding,
      'content-length': String(stats.size),
      'content-type': contentTypeFor(filePath),
      etag,
      'last-modified': stats.mtime.toUTCString(),
      vary: 'Accept-Encoding',
    });
    const isHead = method === 'HEAD';
    const ifNoneMatch = context.req.header('if-none-match');
    const ifModifiedSince = context.req.header('if-modified-since');
    const notModified =
      ifNoneMatch === '*' ||
      (ifNoneMatch?.includes(etag) ?? false) ||
      (!ifNoneMatch && ifModifiedSince !== undefined &&
        Date.parse(ifModifiedSince) >= Math.floor(stats.mtimeMs / 1000) * 1000);

    if (isHead || notModified) {
      headers.delete('content-length');
      return new Response(null, { headers, status: notModified ? 304 : 200 });
    }
    // The server tsconfig has no DOM `BodyInit` global; take the constructor's parameter type instead.
    const body = Readable.toWeb(
      createReadStream(variant),
    ) as ConstructorParameters<typeof Response>[0];
    return new Response(body, { headers });
  };
}

export const compressedAssetsHttpMiddleware = defineHttpMiddleware<Application>({
  name: '@nocobase/app-local/compressed-assets',
  register(router, app) {
    const spa = app.config.get<{ readonly indexPath?: string }>('spa');
    if (!spa?.indexPath) return;
    router.use(
      '*',
      createCompressedAssetsMiddleware({
        rootDir: path.dirname(spa.indexPath),
        basePath: app.publicBasePath,
      }),
    );
  },
});
