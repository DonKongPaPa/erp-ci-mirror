import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { expect, it } from 'vitest';

const exec = promisify(execFile);
const appRoot = fileURLToPath(new URL('../../', import.meta.url));
const provider = path.join(appRoot, 'server/providers/finance-requests.ts');
const snapshot = path.join(appRoot, 'server/providers/finance-requests-snapshot.ts');

async function run(command: string, args: string[], cwd: string): Promise<string> {
  try {
    const { stdout } = await exec(command, args, { cwd });
    return stdout;
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string };
    throw new Error(
      `${command} ${args.join(' ')}\nstdout: ${failure.stdout ?? ''}\nstderr: ${failure.stderr ?? ''}`,
      { cause: error },
    );
  }
}

it('请款快照会被编译进产物，编译产物脱离源码仍能加载', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'finance-snapshot-dist-'));
  try {
    const outDir = path.join(directory, 'dist');
    const config = path.join(directory, 'tsconfig.json');
    await writeFile(
      config,
      JSON.stringify({
        extends: path.join(appRoot, 'tsconfig.server.json'),
        compilerOptions: { rootDir: appRoot, outDir, types: [] },
        include: [provider, snapshot],
      }),
    );
    await run('pnpm', ['exec', 'tsc', '-p', config], appRoot);

    // 旧代码里快照是 .mjs，不会进产物：这一步直接红。
    const emitted = await readFile(
      path.join(outDir, 'server/providers/finance-requests-snapshot.js'),
      'utf8',
    );
    expect(emitted).toContain('FINANCE_REQUEST_SNAPSHOT_KEYS');

    const compiledProvider = await readFile(
      path.join(outDir, 'server/providers/finance-requests.js'),
      'utf8',
    );
    expect(compiledProvider).toContain('./finance-requests-snapshot.js');
    expect(compiledProvider).not.toContain('./finance-requests-snapshot.mjs');

    // 只把 dist 交给 Node：没有源码、没有加载器，产物自己要能跑。
    await writeFile(path.join(outDir, 'package.json'), '{"type":"module"}\n');
    const result = await run(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { financeRequestSnapshot, FINANCE_REQUEST_SNAPSHOT_KEYS } from ${JSON.stringify(
          pathToFileURL(
            path.join(outDir, 'server/providers/finance-requests-snapshot.js'),
          ).href,
        )};
         const view = { id: 'req-1', docType: 'payment_request', docNo: 'FK-1' };
         const out = financeRequestSnapshot(view, ['user-1']);
         console.log(JSON.stringify({ count: FINANCE_REQUEST_SNAPSHOT_KEYS.length, out }));`,
      ],
      directory,
    );
    const loaded = JSON.parse(result) as { count: number; out: Record<string, unknown> };
    expect(loaded.count).toBe(13);
    expect(loaded.out).toMatchObject({ id: 'req-1', docType: 'payment_request', docNo: 'FK-1', approvers: ['user-1'] });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);

it('演示数据脚本仍能用 Node 直接加载快照模块', async () => {
  const target = pathToFileURL(snapshot).href;
  const result = await run(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { financeRequestSnapshot } from ${JSON.stringify(target)};
       console.log(JSON.stringify(financeRequestSnapshot({ id: 'demo-1' }, [])));`,
    ],
    appRoot,
  );
  expect(JSON.parse(result) as Record<string, unknown>).toMatchObject({ id: 'demo-1' });
}, 30_000);
