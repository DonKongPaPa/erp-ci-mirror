// @vitest-environment node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import feedbackFiles from '../../server/config/feedback-files.js';

/**
 * R-008 S2a 守门（验收 5）：
 *  1. 上传路径的业务代码里不再出现写死的盘名；
 *  2. drive.ts 的默认盘仍是 local、local 盘仍是私有；
 *  3. 新配置的默认值与设计稿的配置表一致（改部署配置才换盘，不改代码）。
 * 只读源码与配置工厂，不连库、不连应用，留在 CI 脱敏镜像里。
 */
const appRoot = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const source = (relative: string): string =>
  readFileSync(path.join(appRoot, relative), 'utf8');

describe('R-008 S2a：存储配置守门', () => {
  it('配置默认值照设计稿：盘与前缀、上限、类型、保留期、并发与批量', () => {
    const config = feedbackFiles({} as never) as Record<string, unknown>;
    expect(config).toMatchObject({
      disk: 'local',
      storagePrefix: 'fqc-feedback',
      maxFileSize: 10 * 1024 * 1024,
      bodyHeadroom: 64 * 1024,
      allowedTypes: {
        'image/jpeg': ['jpg', 'jpeg'],
        'image/png': ['png'],
        'image/webp': ['webp'],
        'application/pdf': ['pdf'],
      },
      orphanRetentionDays: 7,
      discardedRetentionDays: 90,
      orphanLimitPerUser: 20,
      uploadConcurrency: 4,
      cleanupBatchSize: 500,
      cleanupDryRun: false,
    });
  });

  it('两处上传的业务代码里没有写死的盘名字符串', () => {
    for (const file of [
      'server/routes/quality.ts',
      'server/providers/doc-files.ts',
    ]) {
      expect(source(file), `${file} 里还有写死的盘名`).not.toMatch(
        /['"]local['"]/u,
      );
    }
  });

  it('drive.ts 的默认盘仍是 local，且 local 盘保持私有', () => {
    const drive = source('server/config/drive.ts');
    expect(drive).toMatch(/default:\s*'local'/u);
    expect(drive).toMatch(
      /local:\s*\{[\s\S]*?driver:\s*'fs'[\s\S]*?visibility:\s*'private'/u,
    );
  });
});
