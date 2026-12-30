import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const appRoot = path.resolve(import.meta.dirname, '../..');

/**
 * `.agents/` holds skills and rules for agents, not application source.
 * `scripts/dev/agent-worktree.sh` links an isolated worktree's `app-local/.agents/skills` to the
 * main checkout's copy, so anything written there lands in the main checkout; a self-referencing
 * symlink under it made Vite's watcher hit `ELOOP` and crash the dev server (2026-12-22). The
 * watcher must therefore ignore the whole `.agents` directory under the app.
 *
 * Asserting the source text of the ignored predicate, as the resolved config does not expose the
 * predicate's source.
 */
describe('Vite 文件监听排除应用目录下的 .agents', () => {
  it('server.watch.ignored 的判断排除 .agents 目录及其子目录', () => {
    const source = readFileSync(path.join(appRoot, 'vite.config.ts'), 'utf8');

    expect(source).toContain("relativePath === '.agents'");
    expect(source).toContain('relativePath.startsWith(`.agents${path.sep}`)');
  });
});
