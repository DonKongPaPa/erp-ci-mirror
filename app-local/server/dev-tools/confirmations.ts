/**
 * R-083 待确认事项的读与算：纯函数，不读文件、不碰数据库，便于按验收标准逐条测。
 *
 * 唯一的问题是入库的清单，答复与处理状态在不入库的 state.json。这里只进开发环境
 * （见 `server/embedded.ts`），部署产物没有这个文件（R-073）。
 */

// 清单与状态文件的校验只有一份实现（纯 .mjs，Node 24 可直接加载）：服务端这里
// re-export，scripts/dev/confirmations.mjs 与守门测试直接 import 同一份，三处不再各读一遍。
import { CONFIRMATION_STATUSES, MAX_ANSWER_LENGTH } from './confirmations-validation.mjs';

export {
  CONFIRMATION_ATTACHMENT_MAX_BYTES,
  CONFIRMATION_LINK_TITLE_MAX,
  CONFIRMATION_LINK_URL_MAX,
  CONFIRMATION_STATUSES,
  InvalidConfirmationList,
  asAnswerAttachment,
  asConfirmationLink,
  asQuestionAttachment,
  emptyConfirmationState,
  imageUploadError,
  normalizeConfirmationState,
  parseQuestionList,
  parseStateFile,
  sanitizeAttachmentName,
} from './confirmations-validation.mjs';
export type {
  AnswerAttachmentShape,
  ConfirmationLinkShape,
  QuestionAttachmentShape,
} from './confirmations-validation.mjs';

export type ConfirmationStatus = 'landed' | 'followup' | 'withdrawn';
export type ConfirmationGroup =
  | 'pending'
  | 'awaiting'
  | 'answered'
  | 'processed';
export type AnswerErrorReason =
  | 'UNKNOWN_ID'
  | 'EMPTY'
  | 'TOO_LONG'
  | 'NOT_IN_OPTIONS'
  | 'MULTIPLE';

/** 单选题存一个字符串；多选题存字符串数组，状态文件里按原形状读写。 */
export type AnswerValue = string | readonly string[];
export type ProcessErrorReason = 'UNKNOWN_ID' | 'INVALID_STATUS' | 'MISSING_REF' | 'MISSING_NOTE';
export type ClarificationErrorReason = 'UNKNOWN_ID' | 'TOO_LONG';

/** 出题方挂在题目上的参考图：file 是仓库根下的相对路径，name 是展示名。 */
export interface QuestionAttachment {
  readonly file: string;
  readonly name: string;
}

/** 出题方挂在题目上的链接；只允许 http / https。 */
export interface QuestionLink {
  readonly title: string;
  readonly url: string;
}

export interface ConfirmationQuestion {
  readonly id: string;
  readonly topic: string;
  readonly question: string;
  readonly default: string;
  readonly options?: readonly string[];
  /** 可选，默认 false = 单选；true 时选项不互斥，可提交一个字符串数组。 */
  readonly multi?: boolean;
  readonly source: string;
  readonly closed?: boolean;
  /** 主会话在文档轮用 `confirmations.mjs explain` 写入；一条问题可有多条，按写入先后排。 */
  readonly explanations?: readonly ConfirmationExplanation[];
  /** 出题方给的参考图与链接，来自入库的问题清单。 */
  readonly attachments?: readonly QuestionAttachment[];
  readonly links?: readonly QuestionLink[];
}

/** 主会话查清后写进问题清单的一条说明（入库文件，由脚本维护）。 */
export interface ConfirmationExplanation {
  readonly at: string;
  readonly asked: string;
  readonly text: string;
}

/** 用户的一次补充说明请求，存在不入库的 state.json；解释到来后补 answeredAt。 */
export interface ConfirmationClarification {
  readonly id: string;
  readonly note: string;
  readonly at: string;
  readonly answeredAt?: string;
}

/** 端点带回的一条请求历史：去掉 id（它已在问题条目上），answeredAt 统一成可空。 */
export interface ViewClarification {
  readonly note: string;
  readonly at: string;
  readonly answeredAt: string | null;
}

/** 用户答复附的图：相对路径、原文件名、字节数、上传时刻；正文 answer / note 不变。 */
export interface AnswerAttachment {
  readonly file: string;
  readonly name: string;
  readonly size: number;
  readonly at: string;
}

export interface AnswerLink {
  readonly title: string;
  readonly url: string;
}

export interface ConfirmationAnswer {
  readonly id: string;
  readonly answer: AnswerValue;
  readonly note: string;
  readonly at: string;
  readonly attachments?: readonly AnswerAttachment[];
  readonly links?: readonly AnswerLink[];
}

export interface ProcessedConfirmation {
  readonly id: string;
  readonly status: ConfirmationStatus;
  readonly ref: string;
  readonly at: string;
  readonly note: string;
}

export interface ConfirmationState {
  readonly answers: readonly ConfirmationAnswer[];
  readonly processed: Readonly<Record<string, ProcessedConfirmation>>;
  /** 只追加；老状态文件没有这个字段，读的时候按空处理。 */
  readonly clarifications?: readonly ConfirmationClarification[];
}

export interface ConfirmationItem extends ConfirmationQuestion {
  readonly latestAnswer: ConfirmationAnswer | null;
  readonly processed: ProcessedConfirmation | null;
  readonly group: ConfirmationGroup;
  readonly clarifications: readonly ViewClarification[];
  readonly explanations: readonly ConfirmationExplanation[];
}

export interface ConfirmationSnapshot {
  readonly generatedAt: string;
  readonly counts: {
    readonly pending: number;
    readonly answered: number;
    readonly processed: number;
  };
  readonly questions: readonly ConfirmationItem[];
}

export class InvalidConfirmationAnswer extends Error {
  constructor(readonly reason: AnswerErrorReason) {
    super(`答复无效：${reason}`);
    this.name = 'InvalidConfirmationAnswer';
  }
}

export class InvalidConfirmationProcess extends Error {
  constructor(readonly reason: ProcessErrorReason) {
    super(`处理状态无效：${reason}`);
    this.name = 'InvalidConfirmationProcess';
  }
}

export class InvalidConfirmationClarification extends Error {
  constructor(readonly reason: ClarificationErrorReason) {
    super(`补充说明请求无效：${reason}`);
    this.name = 'InvalidConfirmationClarification';
  }
}

export function latestAnswer(
  state: ConfirmationState,
  id: string,
): ConfirmationAnswer | null {
  for (let index = state.answers.length - 1; index >= 0; index -= 1) {
    if (state.answers[index]?.id === id) return state.answers[index] ?? null;
  }
  return null;
}

/** 数组只追加，最后一条就是最近一次请求。 */
export function latestClarification(
  state: ConfirmationState,
  id: string,
): ConfirmationClarification | null {
  const all = state.clarifications ?? [];
  for (let index = all.length - 1; index >= 0; index -= 1) {
    if (all[index]?.id === id) return all[index] ?? null;
  }
  return null;
}

/** 「等补充」= 最近一次请求还没有 answeredAt；说明到来后由脚本补上。 */
export function isAwaitingClarification(
  state: ConfirmationState,
  id: string,
): boolean {
  const latest = latestClarification(state, id);
  return latest !== null && latest.answeredAt === undefined;
}

/** note 可空；非空时 1 到 2000 字。 */
export function clarificationError(note: string): ClarificationErrorReason | null {
  if (typeof note !== 'string') return 'TOO_LONG';
  return note.length > MAX_ANSWER_LENGTH ? 'TOO_LONG' : null;
}

/** 只追加一条请求；新请求没有 answeredAt，因此这条问题进入「等补充」。 */
export function appendClarification(
  state: ConfirmationState,
  id: string,
  note: string,
  at: string,
): ConfirmationState {
  return {
    ...state,
    clarifications: [
      ...(state.clarifications ?? []),
      { id, note, at },
    ],
  };
}

/** 主会话写完说明后，把这条问题所有未答的请求标上同一时刻。 */
export function markClarificationsAnswered(
  state: ConfirmationState,
  id: string,
  at: string,
): ConfirmationState {
  return {
    ...state,
    clarifications: (state.clarifications ?? []).map((entry) =>
      entry.id === id && entry.answeredAt === undefined
        ? { ...entry, answeredAt: at }
        : entry,
    ),
  };
}

/** 已处理优先于已答复；关掉且没答复的不进任何一组；最近一次请求没答的进「等补充」。 */
export function groupFor(
  question: ConfirmationQuestion,
  state: ConfirmationState,
): ConfirmationGroup | null {
  if (state.processed[question.id] !== undefined) return 'processed';
  if (latestAnswer(state, question.id) !== null) return 'answered';
  if (question.closed === true) return null;
  if (isAwaitingClarification(state, question.id)) return 'awaiting';
  return 'pending';
}

/**
 * 单选题只许一项：字符串必须落在 options 里（含页面追加的「其他」），单元素数组按那一项校验，
 * 两项以上回 MULTIPLE；多选题可给零到多项的数组（空数组视为没答），每项都要在 options 里。
 * 填空去空白后 1 到 2000 字；多选题收到单个字符串时按一项处理，兼容老调用方。
 */
export function answerError(
  question: ConfirmationQuestion,
  answer: AnswerValue,
): AnswerErrorReason | null {
  if (typeof answer !== 'string') {
    const values: readonly string[] = answer;
    if (question.multi !== true) {
      return values.length > 1
        ? 'MULTIPLE'
        : answerError(question, values[0] ?? '');
    }
    if (values.length === 0) return 'EMPTY';
    for (const value of values) {
      if (typeof value !== 'string' || value.trim().length === 0) return 'EMPTY';
      if (value.trim().length > MAX_ANSWER_LENGTH) return 'TOO_LONG';
      if (question.options !== undefined && !question.options.includes(value))
        return 'NOT_IN_OPTIONS';
    }
    return null;
  }
  if (typeof answer !== 'string' || answer.trim().length === 0) return 'EMPTY';
  if (question.multi === true) return answerError(question, [answer]);
  if (question.options !== undefined) {
    return question.options.includes(answer) ? null : 'NOT_IN_OPTIONS';
  }
  return answer.trim().length > MAX_ANSWER_LENGTH ? 'TOO_LONG' : null;
}

/** 追加一条，历史都留；同一条多次答复以最后一条为准。 */
export function appendAnswer(
  state: ConfirmationState,
  id: string,
  answer: AnswerValue,
  note: string,
  at: string,
  attachments?: readonly AnswerAttachment[],
  links?: readonly AnswerLink[],
): ConfirmationState {
  // 整份状态都要带上：clarifications、processed 不能在某一次写答复时被丢掉
  //（2026-11-30 用户请求补充说明后一答复别的题，「等补充」就清零了）。
  return {
    ...state,
    answers: [
      ...state.answers,
      {
        id,
        answer,
        note,
        at,
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
        ...(links && links.length > 0 ? { links } : {}),
      },
    ],
    processed: state.processed,
  };
}

export function markProcessed(
  state: ConfirmationState,
  id: string,
  status: ConfirmationStatus,
  ref: string,
  note: string,
  at: string,
): ConfirmationState {
  if (!CONFIRMATION_STATUSES.includes(status)) {
    throw new InvalidConfirmationProcess('INVALID_STATUS');
  }
  if (ref.trim().length === 0) throw new InvalidConfirmationProcess('MISSING_REF');
  if (note.trim().length === 0) throw new InvalidConfirmationProcess('MISSING_NOTE');
  // 同上：整份状态都带上，处理一道题不能把补充说明的请求丢掉。
  return {
    ...state,
    answers: state.answers,
    processed: {
      ...state.processed,
      [id]: { id, status, ref, at, note },
    },
  };
}

/** 按主题分组前先按主题、编号排序，页面只管顺序切组。 */
export function buildSnapshot(
  questions: readonly ConfirmationQuestion[],
  state: ConfirmationState,
  generatedAt: string = new Date().toISOString(),
): ConfirmationSnapshot {
  const items: ConfirmationItem[] = questions
    .filter((question) => groupFor(question, state) !== null)
    .map((question) => ({
      ...question,
      latestAnswer: latestAnswer(state, question.id),
      processed: state.processed[question.id] ?? null,
      group: groupFor(question, state) as ConfirmationGroup,
      // 数组即时间升序（只追加），页面据此把「新的在上」倒过来显示。
      clarifications: (state.clarifications ?? [])
        .filter((entry) => entry.id === question.id)
        .map((entry) => ({
          note: entry.note,
          at: entry.at,
          answeredAt: entry.answeredAt ?? null,
        })),
      explanations: question.explanations ?? [],
    }))
    .sort(
      (left, right) =>
        left.topic.localeCompare(right.topic) || left.id.localeCompare(right.id),
    );
  const count = (group: ConfirmationGroup): number =>
    items.filter((item) => item.group === group).length;
  return {
    generatedAt,
    counts: {
      pending: count('pending'),
      answered: count('answered'),
      processed: count('processed'),
    },
    questions: items,
  };
}

/** 主会话脚本用：已答复还没处理，按编号排。 */
export function pendingAnswers(
  questions: readonly ConfirmationQuestion[],
  state: ConfirmationState,
): readonly ConfirmationItem[] {
  return buildSnapshot(questions, state)
    .questions.filter((item) => item.group === 'answered')
    .sort((left, right) => left.id.localeCompare(right.id));
}
