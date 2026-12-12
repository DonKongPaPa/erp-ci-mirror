import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import {
  type AcceptanceChecklistRow,
  type AcceptanceState,
  emptyAcceptanceState,
  parseChecklist,
  normalizeAcceptanceState,
} from './acceptance.js';

/**
 * 两份文件的位置：清单入库，用户标的结论只在本机 `.local/`（不入库）。
 *
 * 仓库根的找法与待确认事项一致：从应用目录向上找带清单文件的那一层。测试可用
 * `ACCEPTANCE_REPO_ROOT` 指到临时目录，不碰主检出的 `.local/`。
 */

const CHECKLIST_RELATIVE = path.join('HANDOFF', 'tasks', 'acceptance-checklist.json');
const STATE_RELATIVE = path.join('.local', 'acceptance', 'state.json');

export class AcceptanceUnavailable extends Error {
  constructor(detail: string) {
    super(`待验收事项的数据源不可用：${detail}`);
    this.name = 'AcceptanceUnavailable';
  }
}

function findRepoRoot(start: string): string | undefined {
  let current = path.resolve(start);
  for (;;) {
    if (existsSync(path.join(current, CHECKLIST_RELATIVE))) return current;
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

/** 环境变量只给测试和脚本指临时仓库根用；正常启动按目录向上找。 */
export function resolveAcceptanceRepoRoot(): string {
  const override = process.env.ACCEPTANCE_REPO_ROOT;
  if (override) return path.resolve(override);
  const root =
    findRepoRoot(process.cwd()) ??
    findRepoRoot(path.resolve(import.meta.dirname, '../../..'));
  if (!root) {
    throw new AcceptanceUnavailable(
      '从应用目录向上找不到待验收清单所在的仓库根。',
    );
  }
  return root;
}

export function stateFilePath(root = resolveAcceptanceRepoRoot()): string {
  return path.join(root, STATE_RELATIVE);
}

export async function readChecklist(): Promise<readonly AcceptanceChecklistRow[]> {
  const file = path.join(resolveAcceptanceRepoRoot(), CHECKLIST_RELATIVE);
  try {
    return parseChecklist(await readFile(file, 'utf8'));
  } catch (error) {
    throw new AcceptanceUnavailable(
      error instanceof Error ? error.message : '读取待验收清单失败',
    );
  }
}

async function readState(): Promise<AcceptanceState> {
  try {
    return normalizeAcceptanceState(
      JSON.parse(await readFile(stateFilePath(), 'utf8')),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return emptyAcceptanceState();
    }
    throw new AcceptanceUnavailable(
      error instanceof Error ? error.message : '读取本机验收状态失败',
    );
  }
}

/** 整体覆盖写：先写同目录临时文件再 rename，半截写不会留下半个 state.json。 */
let writeQueue: Promise<unknown> = Promise.resolve();

function withLock<T>(task: () => Promise<T>): Promise<T> {
  const result = writeQueue.then(task, task);
  writeQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function writeState(state: AcceptanceState): Promise<void> {
  const target = stateFilePath();
  await mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}-${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

export function mutateState<T>(
  change: (state: AcceptanceState) => { state: AcceptanceState; result: T },
): Promise<T> {
  return withLock(async () => {
    const current = await readState();
    const { state, result } = change(current);
    await writeState(state);
    return result;
  });
}

export function readAcceptanceState(): Promise<AcceptanceState> {
  return withLock(readState);
}
