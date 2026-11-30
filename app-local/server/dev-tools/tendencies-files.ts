import { existsSync } from 'node:fs';
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import {
  emptyConfirmationState,
  parseQuestionList,
  parseStateFile as parseConfirmationStateFile,
  type AnswerValue,
  type ConfirmationQuestion,
} from './confirmations.js';
import {
  emptyFeedbackState,
  parseStateFile as parseFeedbackStateFile,
} from './feedback.js';
import {
  DIMENSION_IDS,
  parseDimensionMap,
  type Correction,
  type DimensionId,
  type TendencySources,
} from './tendencies.js';

/**
 * 四路信号的文件位置：登记表、清单、台账与设计文档在仓库里；反馈、答复与纠正在本机 `.local/`（不入库）。
 * 仓库根的找法与另外三片开发工具一致；测试用 `TENDENCIES_REPO_ROOT` 指到临时目录，
 * 绝不碰主检出的 `.local/`。
 */

const REGISTRY_RELATIVE = path.join(
  'HANDOFF',
  'tasks',
  'feature-registry.json',
);
const QUESTIONS_RELATIVE = path.join('HANDOFF', 'tasks', 'confirmations.json');
const DIMENSION_MAP_RELATIVE = path.join(
  'HANDOFF',
  'tasks',
  'tendencies-dimension-map.json',
);
const FEEDBACK_STATE_RELATIVE = path.join('.local', 'feedback', 'state.json');
const CONFIRMATION_STATE_RELATIVE = path.join(
  '.local',
  'confirmations',
  'state.json',
);
const CORRECTIONS_RELATIVE = path.join(
  '.local',
  'tendencies',
  'corrections.json',
);
const LEDGER_RELATIVE = path.join(
  'wiki',
  '项目决策',
  '流程与治理',
  '用户反馈台账.md',
);
const DESIGN_DOCS_RELATIVE = path.join('wiki', '项目决策', '需求', '需求设计');

export class TendenciesUnavailable extends Error {
  constructor(detail: string) {
    super(`用户倾向画像的数据源不可用：${detail}`);
    this.name = 'TendenciesUnavailable';
  }
}

function findRepoRoot(start: string): string | undefined {
  let current = path.resolve(start);
  for (;;) {
    if (existsSync(path.join(current, REGISTRY_RELATIVE))) return current;
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

export function resolveTendenciesRepoRoot(): string {
  const override = process.env.TENDENCIES_REPO_ROOT;
  if (override) return path.resolve(override);
  const root =
    findRepoRoot(process.cwd()) ??
    findRepoRoot(path.resolve(import.meta.dirname, '../../..'));
  if (!root) {
    throw new TendenciesUnavailable(
      '从应用目录向上找不到功能登记表所在的仓库根。',
    );
  }
  return root;
}

async function readOptional(file: string, fallback: string): Promise<string> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    throw error;
  }
}

function isDimension(value: unknown): value is DimensionId {
  return (
    typeof value === 'string' &&
    (DIMENSION_IDS as readonly string[]).includes(value)
  );
}

function parseCorrections(raw: string): readonly Correction[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((entry): Correction[] => {
    if (typeof entry !== 'object' || entry === null) return [];
    const item = entry as Record<string, unknown>;
    if (
      !isDimension(item.dimension) ||
      typeof item.note !== 'string' ||
      typeof item.at !== 'string'
    ) {
      return [];
    }
    return [{ dimension: item.dimension, note: item.note, at: item.at }];
  });
}

async function readDesignChangeRecords(
  root: string,
): Promise<readonly { readonly path: string; readonly text: string }[]> {
  const directory = path.join(root, DESIGN_DOCS_RELATIVE);
  let names: string[];
  try {
    names = (await readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return Promise.all(
    names.map(async (name) => ({
      path: path.join(DESIGN_DOCS_RELATIVE, name),
      text: await readFile(path.join(directory, name), 'utf8'),
    })),
  );
}

/** 只读取，不写任何入库文件；三个本机状态文件缺失时按空起步。 */
export async function readTendencySources(
  root = resolveTendenciesRepoRoot(),
): Promise<{
  readonly sources: TendencySources;
  readonly questions: readonly ConfirmationQuestion[];
  readonly answers: Readonly<Record<string, AnswerValue>>;
  readonly corrections: readonly Correction[];
}> {
  try {
    const [
      feedbackRaw,
      confirmationRaw,
      questionsRaw,
      mapRaw,
      correctionsRaw,
      ledger,
      changeRecords,
    ] = await Promise.all([
      readOptional(path.join(root, FEEDBACK_STATE_RELATIVE), ''),
      readOptional(path.join(root, CONFIRMATION_STATE_RELATIVE), ''),
      readFile(path.join(root, QUESTIONS_RELATIVE), 'utf8'),
      readOptional(path.join(root, DIMENSION_MAP_RELATIVE), '{}'),
      readOptional(path.join(root, CORRECTIONS_RELATIVE), '[]'),
      readOptional(path.join(root, LEDGER_RELATIVE), ''),
      readDesignChangeRecords(root),
    ]);
    const feedbackState =
      feedbackRaw === ''
        ? emptyFeedbackState()
        : parseFeedbackStateFile(feedbackRaw);
    const confirmationState =
      confirmationRaw === ''
        ? emptyConfirmationState()
        : parseConfirmationStateFile(confirmationRaw);
    const questions = parseQuestionList(questionsRaw);
    const answers: Record<string, AnswerValue> = {};
    for (const answer of confirmationState.answers) {
      answers[answer.id] = answer.answer;
    }
    const corrections = parseCorrections(correctionsRaw);
    return {
      sources: {
        feedbacks: feedbackState.items,
        questions,
        answers,
        ledger,
        changeRecords,
        dimensionMap: parseDimensionMap(mapRaw),
      },
      questions,
      answers,
      corrections,
    };
  } catch (error) {
    if (error instanceof TendenciesUnavailable) throw error;
    throw new TendenciesUnavailable(
      error instanceof Error ? error.message : '读取四路信号失败',
    );
  }
}

/** 整体覆盖写：先写同目录临时文件再 rename；串行读—改—写，不提供删除。 */
let writeQueue: Promise<unknown> = Promise.resolve();

function withLock<T>(task: () => Promise<T>): Promise<T> {
  const result = writeQueue.then(task, task);
  writeQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export function appendCorrection(
  dimension: DimensionId,
  note: string,
  at: string,
  root = resolveTendenciesRepoRoot(),
): Promise<Correction> {
  return withLock(async () => {
    const target = path.join(root, CORRECTIONS_RELATIVE);
    const existing = parseCorrections(await readOptional(target, '[]'));
    const correction: Correction = {
      dimension,
      note: note.trim().slice(0, 500),
      at,
    };
    const next = [...existing, correction];
    await mkdir(path.dirname(target), { recursive: true });
    const temporary = `${target}.${process.pid}-${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
      await rename(temporary, target);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
    return correction;
  });
}
