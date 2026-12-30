// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * 时间显示守门（体验官小修片 A 第 6 条补做）：业务页面与业务组件不直接渲染时间字段，
 * 也不自己 slice 时间串；要显示给人看的时间一律走共用格式化（dateTimeText /
 * dateTimeSecondsText / dayText / formatDateTime）。改到新页面时照此写法。
 */

const repoRoot = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');
const roots = [
  path.join(repoRoot, 'app-local', 'client', 'pages'),
  path.join(repoRoot, 'app-local', 'client', 'components', 'erp'),
  path.join(repoRoot, 'app-local', 'client', 'components', 'api-keys'),
];

const RULES: readonly { readonly name: string; readonly pattern: RegExp }[] = [
  {
    name: 'value 直接渲染时间字段',
    pattern:
      /\bvalue:\s*[A-Za-z_$][\w$]*(?:\.[A-Za-z0-9_$]+)*\.(?:createdAt|updatedAt|reportedAt|submittedAt|completedAt|confirmedAt|postedAt|reviewedAt)\s*[,}]/u,
  },
  {
    name: '单元格直接返回时间字段',
    pattern:
      /\bcell:\s*\([^)]*\)\s*=>\s*(?:row\.original|row)\.(?:createdAt|updatedAt|reportedAt|submittedAt|completedAt|confirmedAt|postedAt|reviewedAt)\s*[,)]/u,
  },
  {
    name: '手工 slice 时间串',
    pattern:
      /\.(?:createdAt|updatedAt|reportedAt|submittedAt|completedAt|confirmedAt|postedAt|reviewedAt|at)\??\.slice\(\s*0\s*,\s*10\s*\)/u,
  },
  {
    name: 'span 直接渲染时间字段',
    pattern:
      /<span[^>]*>\s*\{[^}]*\.(?:createdAt|updatedAt|reportedAt|submittedAt|completedAt|confirmedAt|postedAt|reviewedAt)\s*\}/u,
  },
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(?:ts|tsx)$/u.test(entry.name) ? [full] : [];
  });
}

describe('时间显示守门', () => {
  it('业务页面与组件不直接渲染或手工截断时间字段', () => {
    const findings: string[] = [];
    for (const root of roots) {
      for (const file of sourceFiles(root)) {
        const lines = readFileSync(file, 'utf8').split('\n');
        lines.forEach((line, index) => {
          for (const rule of RULES) {
            if (rule.pattern.test(line)) {
              findings.push(
                `${path.relative(repoRoot, file)}:${index + 1} ${rule.name}: ${line.trim()}`,
              );
            }
          }
        });
      }
    }
    expect(findings).toEqual([]);
  });
});
