// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * R034-01 验收 3：`app-local/server` 里（测试除外）不许再有人把周期任务加回
 * jobs 的旧机制 —— 那样的任务不会出现在调度插件的 `GET /schedules` 里，
 * 定时任务页就会漏项。
 *
 * 变异自检：在任一 provider 里临时加回一处 `addJob(`，这条必须红。
 */
const appRoot = path.resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '../..',
);
const serverDir = path.join(appRoot, 'server');

function typescriptFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const entryPath = path.join(directory, entry);
    if (statSync(entryPath).isDirectory()) return typescriptFiles(entryPath);
    return entryPath.endsWith('.ts') ? [entryPath] : [];
  });
}

describe('周期任务的声明式入口', () => {
  it('server 里没有 addJob( 与 getScheduleExecutor( 的直接调用', () => {
    const hits: string[] = [];
    for (const file of typescriptFiles(serverDir)) {
      const lines = readFileSync(file, 'utf8').split('\n');
      for (const [index, line] of lines.entries()) {
        if (line.includes('addJob(') || line.includes('getScheduleExecutor(')) {
          hits.push(
            `${path.relative(appRoot, file)}:${index + 1}: ${line.trim()}`,
          );
        }
      }
    }
    expect(
      hits,
      '周期任务一律走调度插件的 defineSchedule；直接调用会把任务从定时任务页漏掉。',
    ).toEqual([]);
  });
});
