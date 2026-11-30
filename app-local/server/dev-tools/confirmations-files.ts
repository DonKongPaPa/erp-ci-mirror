import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import {
  type AnswerAttachment,
  type ConfirmationQuestion,
  type ConfirmationState,
  emptyConfirmationState,
  parseQuestionList,
  parseStateFile,
} from './confirmations.js';
import {
  asQuestionAttachment,
  imageUploadError,
  sanitizeAttachmentName,
} from './confirmations-validation.mjs';

/**
 * 两份文件的位置：清单在仓库里，状态在本机 `.local/`（不入库）。
 *
 * 仓库根的找法与需求池看板一致：从应用目录向上找带清单文件的那一层。测试可以通过
 * `CONFIRMATIONS_REPO_ROOT` 指到临时目录，不碰主检出的 `.local/`。
 */

const QUESTIONS_RELATIVE = path.join('HANDOFF', 'tasks', 'confirmations.json');
const STATE_RELATIVE = path.join('.local', 'confirmations', 'state.json');

export class ConfirmationsUnavailable extends Error {
  constructor(detail: string) {
    super(`待确认事项的数据源不可用：${detail}`);
    this.name = 'ConfirmationsUnavailable';
  }
}

function readableSync(candidate: string): boolean {
  return existsSync(candidate);
}

function findRepoRoot(start: string): string | undefined {
  let current = path.resolve(start);
  for (;;) {
    if (readableSync(path.join(current, QUESTIONS_RELATIVE))) return current;
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

/** 环境变量只给测试和脚本指临时仓库根用；正常启动按目录向上找。 */
export function resolveConfirmationsRepoRoot(): string {
  const override = process.env.CONFIRMATIONS_REPO_ROOT;
  if (override) return path.resolve(override);
  const root =
    findRepoRoot(process.cwd()) ??
    findRepoRoot(path.resolve(import.meta.dirname, '../../..'));
  if (!root) {
    throw new ConfirmationsUnavailable(
      '从应用目录向上找不到问题清单所在的仓库根。',
    );
  }
  return root;
}

export function stateFilePath(root = resolveConfirmationsRepoRoot()): string {
  return path.join(root, STATE_RELATIVE);
}

export async function readQuestions(): Promise<readonly ConfirmationQuestion[]> {
  const file = path.join(resolveConfirmationsRepoRoot(), QUESTIONS_RELATIVE);
  try {
    return parseQuestionList(await readFile(file, 'utf8'));
  } catch (error) {
    throw new ConfirmationsUnavailable(
      error instanceof Error ? error.message : '读取问题清单失败',
    );
  }
}

async function readState(): Promise<ConfirmationState> {
  try {
    return parseStateFile(await readFile(stateFilePath(), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return emptyConfirmationState();
    }
    throw new ConfirmationsUnavailable(
      error instanceof Error ? error.message : '读取答复状态失败',
    );
  }
}

/**
 * 整体覆盖写：先写同目录的临时文件再 rename，半截写不会留下半个 state.json。
 * 串行执行读—改—写（简单的进程内互斥），单机单用户够用；不提供删除。
 */
let writeQueue: Promise<unknown> = Promise.resolve();

function withLock<T>(task: () => Promise<T>): Promise<T> {
  const result = writeQueue.then(task, task);
  writeQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function writeState(state: ConfirmationState): Promise<void> {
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
  change: (state: ConfirmationState) => { state: ConfirmationState; result: T },
): Promise<T> {
  return withLock(async () => {
    const current = await readState();
    const { state, result } = change(current);
    await writeState(state);
    return result;
  });
}

export async function readConfirmationState(): Promise<ConfirmationState> {
  return withLock(readState);
}

/**
 * 答复与参考图共用的本机附件盘：只在 `.local/` 下，不进业务附件表、不入库。
 * 落盘名由服务端生成（uuid + 后缀），展示名是清洗过的原名，路径在 state / 清单里记相对路径。
 */
export class ConfirmationsAttachmentError extends Error {
  constructor(readonly code: string) {
    super(`附图不可用：${code}`);
    this.name = 'ConfirmationsAttachmentError';
  }
}

export function attachmentsDirectory(id: string): string {
  return path.join(
    resolveConfirmationsRepoRoot(),
    '.local',
    'confirmations',
    'attachments',
    id,
  );
}

export async function saveAttachment(
  id: string,
  upload: { readonly name: string; readonly type: string; readonly size: number; readonly bytes: Uint8Array },
): Promise<AnswerAttachment> {
  const reason = imageUploadError(upload);
  if (reason !== null) throw new ConfirmationsAttachmentError(reason);
  const name = sanitizeAttachmentName(upload.name);
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  const stored = `${randomUUID()}.${ext}`;
  const file = `.local/confirmations/attachments/${id}/${stored}`;
  // asQuestionAttachment 是本模块与清单共用的路径判据；生成前先验一次，绝不写目录之外。
  if (asQuestionAttachment({ file, name }, id) === undefined) {
    throw new ConfirmationsAttachmentError('INVALID_PATH');
  }
  const directory = attachmentsDirectory(id);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, stored), upload.bytes);
  return { file, name, size: upload.size, at: new Date().toISOString() };
}

/** 读取内容时再验一次路径与题号，挡住 `..`、编码绕过和跨题读取。 */
export async function readAttachment(
  id: string,
  storedName: string,
): Promise<{ readonly bytes: Buffer; readonly contentType: string }> {
  const file = `.local/confirmations/attachments/${id}/${storedName}`;
  const checked = asQuestionAttachment({ file, name: storedName }, id);
  if (checked === undefined) throw new ConfirmationsAttachmentError('INVALID_PATH');
  const ext = storedName.slice(storedName.lastIndexOf('.') + 1).toLowerCase();
  const contentType =
    ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  try {
    return { bytes: await readFile(path.join(resolveConfirmationsRepoRoot(), file)), contentType };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new ConfirmationsAttachmentError('FILE_NOT_FOUND');
    // 超长文件名等文件系统错误是坏请求，不该漏成 500。
    if (code === 'ENAMETOOLONG' || code === 'EISDIR' || code === 'EACCES') {
      throw new ConfirmationsAttachmentError('INVALID_PATH');
    }
    throw error;
  }
}
