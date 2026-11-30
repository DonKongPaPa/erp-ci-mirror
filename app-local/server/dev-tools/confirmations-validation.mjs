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

/** 附图都存在本机 `.local/confirmations/attachments/<题号>/` 下，不进业务附件表。 */
export const CONFIRMATION_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;
export const CONFIRMATION_LINK_TITLE_MAX = 200;
export const CONFIRMATION_LINK_URL_MAX = 2048;
const STORED_NAME_MAX = 200;
const IMAGE_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};
const ATTACHMENT_FILE = /^\.local\/confirmations\/attachments\/([A-Za-z0-9]+-\d{2})\/([^/\\]+)$/u;
// 落盘名允许中文等可读字符，但不许路径分隔符、控制字符或前导点（挡住 `..` 与隐藏文件）。
// eslint-disable-next-line no-control-regex -- 控制字符来自不可信文件名，必须在清洗时挡住。
const STORED_NAME = /^(?!\.)[^/\\\u0000-\u001f\u007f][^/\\\u0000-\u001f\u007f]*\.(png|jpg|jpeg|webp)$/iu;

/** 文件名清洗：去路径、控制字符和前导点；原文件名只用于展示，落盘另起安全名。 */
export function sanitizeAttachmentName(value) {
  if (typeof value !== 'string') return 'image';
  const base = value.normalize('NFC').split(/[\\/]/u).pop() ?? '';
  const cleaned = base
    // eslint-disable-next-line no-control-regex -- 控制字符来自不可信文件名，必须剥掉。
    .replace(/[\u0000-\u001f\u007f]/gu, '')
    .replace(/^\.+/u, '')
    .trim();
  return cleaned.length > 0 ? cleaned : 'image';
}

function extensionOf(name) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function magicMatches(ext, bytes) {
  const at = (index) => bytes[index] ?? -1;
  if (ext === 'png')
    return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every(
      (byte, index) => at(index) === byte,
    );
  if (ext === 'jpg' || ext === 'jpeg')
    return at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff && at(3) !== 0x00;
  if (ext === 'webp')
    return [0x52, 0x49, 0x46, 0x46].every((byte, index) => at(index) === byte) &&
      [0x57, 0x45, 0x42, 0x50].every((byte, index) => at(index + 8) === byte);
  return false;
}

/** 上传前的唯一判据：后缀、声明类型、魔数三者一致，且不超过 5 MiB。 */
export function imageUploadError({ name, type, size, bytes }) {
  const ext = extensionOf(sanitizeAttachmentName(name));
  if (Object.hasOwn(IMAGE_TYPES, ext) !== true) return 'INVALID_TYPE';
  if (String(type).toLowerCase() !== IMAGE_TYPES[ext]) return 'INVALID_TYPE';
  if (!Number.isInteger(size) || size < 0 || size > CONFIRMATION_ATTACHMENT_MAX_BYTES)
    return 'TOO_LARGE';
  const actual = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (actual.length > CONFIRMATION_ATTACHMENT_MAX_BYTES) return 'TOO_LARGE';
  return magicMatches(ext, actual) ? null : 'BAD_MAGIC';
}

/** 清单里的参考图：只记相对路径与展示名，路径必须落在该题自己的附件目录下。 */
export function asQuestionAttachment(value, id) {
  if (typeof value !== 'object' || value === null) return undefined;
  const item = value;
  if (!nonEmptyString(item.file) || !nonEmptyString(item.name)) return undefined;
  const matched = ATTACHMENT_FILE.exec(item.file);
  if (
    !matched ||
    matched[1] !== id ||
    (matched[2]?.length ?? 0) > STORED_NAME_MAX ||
    !STORED_NAME.test(matched[2] ?? '')
  ) {
    return undefined;
  }
  if (!Object.hasOwn(IMAGE_TYPES, extensionOf(matched[2] ?? ''))) return undefined;
  return { file: item.file, name: item.name };
}

/** 答复里的附图：相对路径、原文件名、字节数、上传时刻；只读合法条目。 */
export function asAnswerAttachment(value, id) {
  const base = asQuestionAttachment(value, id);
  if (base === undefined || typeof value !== 'object' || value === null) return undefined;
  const item = value;
  if (
    !nonEmptyString(item.at) ||
    !Number.isInteger(item.size) ||
    item.size < 0 ||
    item.size > CONFIRMATION_ATTACHMENT_MAX_BYTES
  ) {
    return undefined;
  }
  return { ...base, size: item.size, at: item.at };
}

/**
 * 站内路径：只许 `/main/` 开头，不含 `..`、反斜杠、控制字符或协议。
 * 不写绝对地址是为了演示域名下仍能跳回应用自己的页面（由客户端 Link 处理）。
 */
export function isInternalConfirmationLink(url) {
  return (
    typeof url === 'string' &&
    url.startsWith('/main/') &&
    !url.includes('..') &&
    !url.includes('\\') &&
    !url.includes('://') &&
    // eslint-disable-next-line no-control-regex -- 不可信链接里的控制字符必须拒绝。
    !/[\u0000-\u001f\u007f]/u.test(url)
  );
}

/** 链接收 http / https 或站内 `/main/...`，标题 ≤200、地址 ≤2048。 */
export function asConfirmationLink(value) {
  if (typeof value !== 'object' || value === null) return undefined;
  const item = value;
  if (
    !nonEmptyString(item.title) ||
    item.title.length > CONFIRMATION_LINK_TITLE_MAX ||
    !nonEmptyString(item.url) ||
    item.url.length > CONFIRMATION_LINK_URL_MAX
  ) {
    return undefined;
  }
  if (isInternalConfirmationLink(item.url)) {
    return { title: item.title, url: item.url };
  }
  let url;
  try {
    url = new URL(item.url);
  } catch {
    return undefined;
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.hostname.length === 0) {
    return undefined;
  }
  return { title: item.title, url: item.url };
}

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
export function parseQuestionList(raw, options = {}) {
  const strictExtras = options.strictExtras === true;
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
    // 新字段只能人工编辑入库清单：坏条目隔离到该题的附件区，绝不重演整份清单 503。
    // strictExtras 只给 `confirmations.mjs validate` 用：文档轮写清单前先拦下来。
    const extras = { attachments: undefined, links: undefined };
    if (item.attachments !== undefined) {
      const parsed = Array.isArray(item.attachments)
        ? item.attachments.map((entry) => asQuestionAttachment(entry, item.id))
        : [];
      if (!Array.isArray(item.attachments) || parsed.some((entry) => entry === undefined)) {
        const detail = `${item.id} 的 attachments 格式不对。`;
        if (strictExtras) throw new InvalidConfirmationList(detail);
        console.error(`待确认事项 ${detail}已忽略该题附图，题目本身照常返回。`);
      } else {
        extras.attachments = parsed;
      }
    }
    if (item.links !== undefined) {
      const parsed = Array.isArray(item.links)
        ? item.links.map((entry) => asConfirmationLink(entry))
        : [];
      if (!Array.isArray(item.links) || parsed.some((entry) => entry === undefined)) {
        const detail = `${item.id} 的 links 格式不对。`;
        if (strictExtras) throw new InvalidConfirmationList(detail);
        console.error(`待确认事项 ${detail}已忽略该题链接，题目本身照常返回。`);
      } else {
        extras.links = parsed;
      }
    }
    const { attachments, links } = extras;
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
      ...(attachments !== undefined ? { attachments } : {}),
      ...(links !== undefined ? { links } : {}),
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
  const attachments = Array.isArray(item.attachments)
    ? item.attachments.flatMap((entry) => {
        const valid = asAnswerAttachment(entry, item.id);
        return valid ? [valid] : [];
      })
    : undefined;
  const links = Array.isArray(item.links)
    ? item.links.flatMap((entry) => {
        const valid = asConfirmationLink(entry);
        return valid ? [valid] : [];
      })
    : undefined;
  return {
    id: item.id,
    answer,
    note: typeof item.note === 'string' ? item.note : '',
    at: item.at,
    ...(attachments !== undefined ? { attachments } : {}),
    ...(links !== undefined ? { links } : {}),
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

const MAX_CLARIFICATION_NOTE_LENGTH = 2000;

function asClarification(value) {
  if (typeof value !== 'object' || value === null) return undefined;
  const item = value;
  // 备注可以是空串（页面允许只点「请补充说明」不写想看什么）；2026-11-30 之前这里要求非空，
  // 空备注的请求下一次读状态文件时就被丢掉 —— 题目刷新后回到「待确认」。
  if (
    !nonEmptyString(item.id) ||
    typeof item.note !== 'string' ||
    item.note.length > MAX_CLARIFICATION_NOTE_LENGTH ||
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
