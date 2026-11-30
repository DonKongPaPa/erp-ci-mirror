/**
 * R-083 待确认事项的清单与状态文件校验：服务端、处理脚本、守门测试共用的唯一一份实现。
 *
 * 用纯 .mjs 是为了让 Node 24 能直接 import —— 服务端 confirmations.ts 里有参数属性，
 * 只擦除类型的加载器读不了它。服务端模块从这份文件 re-export 同名函数，校验规则只改这里；
 * scripts/dev/confirmations.mjs 与 tests/project/confirmations-list-valid.test.ts 也直接 import 它。
 */

export const CONFIRMATION_STATUSES = ['landed', 'followup', 'withdrawn'];
const MAX_ANSWER_LENGTH = 2000;
const QUESTION_ID = /^[A-Za-z0-9]+-\d{2}$/u;

export class InvalidConfirmationList extends Error {
  constructor(detail) {
    super(`问题清单不可用：${detail}`);
    this.name = 'InvalidConfirmationList';
  }
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isStringArray(value) {
  return Array.isArray(value) && value.every(nonEmptyString);
}

/** 多选答复必须是非空数组：「选零项」只是草稿态，没提交就不该有一条答复。 */
function isAnswerArray(value) {
  return Array.isArray(value) && value.length > 0 && value.every(nonEmptyString);
}

function asExplanation(value) {
  if (typeof value !== 'object' || value === null) return undefined;
  const item = value;
  if (
    !nonEmptyString(item.at) ||
    !nonEmptyString(item.asked) ||
    typeof item.text !== 'string'
  ) {
    return undefined;
  }
  return { at: item.at, asked: item.asked, text: item.text };
}

/** 清单必须是对象数组、`id` 不重复且字段齐全；一处坏就整块不认，不静默跳过。 */
export function parseQuestionList(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new InvalidConfirmationList('不是合法的 JSON。');
  }
  if (!Array.isArray(parsed)) throw new InvalidConfirmationList('顶层不是数组。');
  const ids = new Set();
  return parsed.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null) {
      throw new InvalidConfirmationList(`第 ${index + 1} 条不是对象。`);
    }
    const item = entry;
    if (!nonEmptyString(item.id) || !QUESTION_ID.test(item.id)) {
      throw new InvalidConfirmationList(`第 ${index + 1} 条的 id 不合格式。`);
    }
    if (ids.has(item.id)) {
      throw new InvalidConfirmationList(`id 重复：${item.id}。`);
    }
    ids.add(item.id);
    if (
      !nonEmptyString(item.topic) ||
      !nonEmptyString(item.question) ||
      !nonEmptyString(item.default) ||
      !nonEmptyString(item.source)
    ) {
      throw new InvalidConfirmationList(`${item.id} 缺 topic/question/default/source。`);
    }
    if (item.options !== undefined && !isStringArray(item.options)) {
      throw new InvalidConfirmationList(`${item.id} 的 options 不是非空字符串数组。`);
    }
    if (item.closed !== undefined && typeof item.closed !== 'boolean') {
      throw new InvalidConfirmationList(`${item.id} 的 closed 不是布尔值。`);
    }
    // 不写 multi 就是单选题（默认 false）：老清单一个字节不改，行为也不变。
    if (item.multi !== undefined && typeof item.multi !== 'boolean') {
      throw new InvalidConfirmationList(`${item.id} 的 multi 不是布尔值。`);
    }
    let explanations;
    if (item.explanations !== undefined) {
      if (
        !Array.isArray(item.explanations) ||
        item.explanations.some((entry) => asExplanation(entry) === undefined)
      ) {
        throw new InvalidConfirmationList(`${item.id} 的 explanations 格式不对。`);
      }
      explanations = item.explanations.map((entry) => asExplanation(entry));
    }
    return {
      id: item.id,
      topic: item.topic,
      question: item.question,
      default: item.default,
      source: item.source,
      ...(item.options !== undefined ? { options: item.options } : {}),
      ...(item.multi !== undefined ? { multi: item.multi } : {}),
      ...(item.closed !== undefined ? { closed: item.closed } : {}),
      ...(explanations !== undefined ? { explanations } : {}),
    };
  });
}

export function emptyConfirmationState() {
  return { answers: [], processed: {} };
}

function asAnswer(value) {
  if (typeof value !== 'object' || value === null) return undefined;
  const item = value;
  // 单选存字符串、多选存字符串数组；原样读出，下游按各自口径显示，不拍平成字符串。
  const answer = nonEmptyString(item.answer) ? item.answer : isAnswerArray(item.answer) ? item.answer : undefined;
  if (!nonEmptyString(item.id) || answer === undefined || !nonEmptyString(item.at)) {
    return undefined;
  }
  return {
    id: item.id,
    answer,
    note: typeof item.note === 'string' ? item.note : '',
    at: item.at,
  };
}

function asProcessed(value) {
  if (typeof value !== 'object' || value === null) return undefined;
  const item = value;
  if (
    !nonEmptyString(item.id) ||
    !nonEmptyString(item.ref) ||
    !nonEmptyString(item.at) ||
    !nonEmptyString(item.note) ||
    !CONFIRMATION_STATUSES.includes(item.status)
  ) {
    return undefined;
  }
  return {
    id: item.id,
    status: item.status,
    ref: item.ref,
    at: item.at,
    note: item.note,
  };
}

function asClarification(value) {
  if (typeof value !== 'object' || value === null) return undefined;
  const item = value;
  if (
    !nonEmptyString(item.id) ||
    !nonEmptyString(item.note) ||
    !nonEmptyString(item.at)
  ) {
    return undefined;
  }
  return {
    id: item.id,
    note: item.note,
    at: item.at,
    ...(typeof item.answeredAt === 'string' && item.answeredAt.length > 0
      ? { answeredAt: item.answeredAt }
      : {}),
  };
}

/** 状态文件读坏了就按空起步：它只是本机状态，丢一条坏记录不该让整页打不开。 */
export function normalizeConfirmationState(value) {
  if (typeof value !== 'object' || value === null) return emptyConfirmationState();
  const item = value;
  const answers = Array.isArray(item.answers)
    ? item.answers.flatMap((answer) => {
        const valid = asAnswer(answer);
        return valid ? [valid] : [];
      })
    : [];
  const processed = {};
  if (typeof item.processed === 'object' && item.processed !== null) {
    for (const [id, value] of Object.entries(item.processed)) {
      const valid = asProcessed(value);
      if (valid?.id === id) processed[id] = valid;
    }
  }
  // 老状态文件没有 clarifications：不补一个空字段，保持它读出来还是原来的形状。
  const clarifications = Array.isArray(item.clarifications)
    ? item.clarifications.flatMap((entry) => {
        const valid = asClarification(entry);
        return valid ? [valid] : [];
      })
    : undefined;
  return {
    answers,
    processed,
    ...(clarifications !== undefined ? { clarifications } : {}),
  };
}

export function parseStateFile(raw) {
  try {
    return normalizeConfirmationState(JSON.parse(raw));
  } catch {
    return emptyConfirmationState();
  }
}

export { MAX_ANSWER_LENGTH };
