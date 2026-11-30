import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * R-104：PWA 可安装支持。只用静态文件做判定 —— Manifest 是 Chromium/Brave 现行判据的入口，
 * 图标尺寸与相对链接是安装提示能不能出现的前置条件；不缓存守卫守住演示环境不会被旧页面留住。
 */

const appRoot = path.resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '../..',
);
const publicDir = path.join(appRoot, 'public');
const manifestPath = path.join(publicDir, 'manifest.json');
const indexPath = path.join(appRoot, 'index.html');

type Manifest = {
  name?: string;
  short_name?: string;
  start_url?: string;
  scope?: string;
  display?: string;
  prefer_related_applications?: boolean;
  theme_color?: string;
  background_color?: string;
  icons?: Array<{
    src?: string;
    sizes?: string;
    type?: string;
    purpose?: string;
  }>;
};

function readManifest(): Manifest {
  return JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;
}

function pngSize(file: string): { width: number; height: number } {
  const bytes = readFileSync(file);
  expect(
    bytes.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    ),
    `${file} 不是 PNG`,
  ).toBe(true);
  expect(bytes.subarray(12, 16).toString('ascii'), `${file} 缺少 IHDR`).toBe(
    'IHDR',
  );
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}

/** 收集会随产物一起发布的静态文件：public/ 下所有文件，加上 index.html。 */
function shippedFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) found.push(...shippedFiles(full));
    else found.push(full);
  }
  return found;
}

describe('R-104 PWA 可安装支持', () => {
  it('manifest 是合法 JSON 且含现行 Chromium/Brave 判据的必填项', () => {
    const manifest = readManifest();
    expect(manifest.name).toBeTruthy();
    expect(manifest.short_name).toBeTruthy();
    // 相对地址以 manifest URL 为基准；manifest 在 /main/ 下，两者都解析回 /main/。
    expect(manifest.start_url).toBe('./');
    expect(manifest.scope).toBe('./');
    expect(manifest.display).toBe('standalone');
    expect(manifest.prefer_related_applications ?? false).toBe(false);
    expect(manifest.theme_color).toMatch(/^#[0-9a-fA-F]{6}$/u);
    expect(manifest.background_color).toMatch(/^#[0-9a-fA-F]{6}$/u);

    const icons = manifest.icons ?? [];
    expect(icons.map((icon) => icon.sizes)).toEqual(
      expect.arrayContaining(['192x192', '512x512']),
    );
    expect(
      icons.some((icon) => (icon.purpose ?? '').includes('maskable')),
    ).toBe(true);
    expect(icons.every((icon) => icon.type === 'image/png')).toBe(true);
    expect(icons.every((icon) => (icon.src ?? '').startsWith('./'))).toBe(true);
  });

  it('图标文件存在、PNG 合法且尺寸与 manifest 声明一致', () => {
    const manifest = readManifest();
    const icons = manifest.icons ?? [];
    expect(icons.length).toBeGreaterThanOrEqual(3);
    for (const icon of icons) {
      const src = icon.src ?? '';
      expect(src.startsWith('./assets/'), `图标不在 public/assets 下：${src}`).toBe(
        true,
      );
      const file = path.join(publicDir, src.slice(2));
      const { width, height } = pngSize(file);
      const [declaredWidth, declaredHeight] = (icon.sizes ?? '').split('x');
      expect(width).toBe(Number(declaredWidth));
      expect(height).toBe(Number(declaredHeight));
    }
    expect(pngSize(path.join(publicDir, 'assets/icon-192.png'))).toEqual({
      width: 192,
      height: 192,
    });
    expect(pngSize(path.join(publicDir, 'assets/icon-512.png'))).toEqual({
      width: 512,
      height: 512,
    });
    expect(
      pngSize(path.join(publicDir, 'assets/icon-maskable-512.png')),
    ).toEqual({ width: 512, height: 512 });
  });

  it('发布资源里没有 Service Worker 注册，也没有任何缓存调用', () => {
    const files = [...shippedFiles(publicDir), indexPath];
    // 前置条件：确实取到了待检查的文件，否则「没有命中」是真空断言。
    expect(files.length).toBeGreaterThanOrEqual(5);
    expect(files).toContain(manifestPath);
    expect(files).toContain(indexPath);
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      expect(source, `${file} 里出现了缓存调用`).not.toMatch(/\bcaches\./u);
      expect(source, `${file} 里注册了 Service Worker`).not.toMatch(
        /serviceWorker/u,
      );
    }
  });

  it('index.html 带 manifest 链接与 iOS 元数据，链接都以 ./ 开头', () => {
    const html = readFileSync(indexPath, 'utf8');
    expect(html).toMatch(
      /<link\b[^>]*rel="manifest"[^>]*href="\.\/manifest\.json"/u,
    );
    expect(html).toMatch(/<link\b[^>]*rel="apple-touch-icon"/u);
    expect(html).toMatch(/name="apple-mobile-web-app-capable"/u);
    expect(html).toMatch(/name="apple-mobile-web-app-status-bar-style"/u);
    expect(html).toMatch(/name="theme-color"/u);
    // manifest 不能硬编码绝对路径：框架只重写 ./ 开头的链接到挂载前缀。
    expect(html).not.toMatch(/href="\/manifest\.json"/u);
  });
});
