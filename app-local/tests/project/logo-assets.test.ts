// @vitest-environment node
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const publicDir = path.resolve(import.meta.dirname, '../../public/assets');

async function pngSize(file: string): Promise<{ width: number; height: number }> {
  const buffer = await readFile(path.join(publicDir, file));
  expect(buffer.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/** The render slots are 36x36 (mark) and 32px high (wide logo); 2x is enough for retina screens. */
describe('brand logo files stay within their 2x render slots', () => {
  it.each(['logo-mark.png', 'logo-mark-dark.png'])(
    '%s is at most 72x72',
    async (file) => {
      const size = await pngSize(file);
      expect(size.width).toBeLessThanOrEqual(72);
      expect(size.height).toBeLessThanOrEqual(72);
      expect((await stat(path.join(publicDir, file))).size).toBeLessThan(16 * 1024);
    },
  );

  it.each(['logo.png', 'logo-dark.png'])(
    '%s is at most 64px high with its aspect ratio kept',
    async (file) => {
      const size = await pngSize(file);
      expect(size.height).toBeLessThanOrEqual(64);
      expect(size.width).toBeGreaterThan(size.height * 3);
      expect((await stat(path.join(publicDir, file))).size).toBeLessThan(16 * 1024);
    },
  );
});
