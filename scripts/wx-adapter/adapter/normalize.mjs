import { AdapterError } from './errors.mjs';

/** 投递端点的正文上限（`schemas.ts` 的 content max(8000)）。 */
export const MAX_CONTENT_LENGTH = 8_000;
/** `wt:<读群号>:<群id>:<serverId>` 的总长上限（设计 68 行与 schema 一致）。 */
export const MAX_EXTERNAL_ID_LENGTH = 128;
/** 一次反馈最多 10 个附件（设计映射表 attachmentIds）。 */
export const MAX_ATTACHMENTS = 10;

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function nonEmptyString(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * 微信号：优先取 alias，为空时回退 wxid（主会话 2026-12-23 裁决）。
 * 两者都为空时返回 null（投递请求体里省略该字段）。
 *
 * @param {{ senderAlias?: unknown, senderWxid?: unknown }} raw
 * @returns {string | null}
 */
export function selectSenderContact(raw) {
  return nonEmptyString(raw.senderAlias) ?? nonEmptyString(raw.senderWxid);
}

/**
 * `externalId` 确定性生成：`wt:<读群号>:<群id>:<serverId>`，总长 ≤ 128。
 * 群 id 原样保留（含 `@chatroom`），不做清洗（主会话裁决）。
 * 超长时明确抛错，不截断（截断会撞 id）；serverId 缺失不在这里编造回退。
 *
 * @param {{ readGroupNo?: unknown, groupExternalId?: unknown, serverId?: unknown }} raw
 * @returns {string}
 */
export function buildExternalId(raw) {
  const parts = {};
  for (const field of ['readGroupNo', 'groupExternalId', 'serverId']) {
    const value = raw?.[field];
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new AdapterError(
        'INVALID_EXTERNAL_ID_PARTS',
        `原始消息缺少 ${field}，externalId 无法确定性生成`,
      );
    }
    parts[field] = value;
  }
  const externalId = `wt:${parts.readGroupNo}:${parts.groupExternalId}:${parts.serverId}`;
  if (externalId.length > MAX_EXTERNAL_ID_LENGTH) {
    throw new AdapterError(
      'EXTERNAL_ID_TOO_LONG',
      `externalId 长度 ${externalId.length} 超过上限 ${MAX_EXTERNAL_ID_LENGTH}`,
    );
  }
  return externalId;
}

/**
 * 正文超过 8000 截断到 8000 并记一条日志（主会话裁决：不拆条）。
 * 日志只写长度，不写正文。
 *
 * @param {string} content
 * @param {{ event: (name: string, fields?: Record<string, unknown>) => string } | undefined} logger
 */
function truncateContent(content, logger) {
  if (content.length <= MAX_CONTENT_LENGTH) return content;
  logger?.event('content_truncated', {
    fromLength: content.length,
    toLength: MAX_CONTENT_LENGTH,
  });
  return content.slice(0, MAX_CONTENT_LENGTH);
}

/**
 * @param {unknown} raw
 * @returns {{
 *   messageTimeMs: number,
 *   content: string,
 *   thumbnailFiles: string[],
 *   groupExternalId: string,
 *   senderGroupId: string,
 * }}
 */
function validateRawMessage(raw) {
  if (raw === null || typeof raw !== 'object') {
    throw new AdapterError('INVALID_RAW_MESSAGE', '原始消息不是对象');
  }
  const message = /** @type {Record<string, unknown>} */ (raw);
  if (typeof message.messageTimeMs !== 'number' || !Number.isFinite(message.messageTimeMs)) {
    throw new AdapterError('INVALID_RAW_MESSAGE', '原始消息缺少合法的 messageTimeMs');
  }
  if (typeof message.content !== 'string') {
    throw new AdapterError('INVALID_RAW_MESSAGE', '原始消息缺少字符串 content');
  }
  if (typeof message.groupExternalId !== 'string' || message.groupExternalId.trim().length === 0) {
    throw new AdapterError('INVALID_EXTERNAL_ID_PARTS', '原始消息缺少 groupExternalId');
  }
  if (typeof message.senderGroupId !== 'string' || message.senderGroupId.trim().length === 0) {
    throw new AdapterError('INVALID_EXTERNAL_ID_PARTS', '原始消息缺少 senderGroupId');
  }
  if (typeof message.senderNickname !== 'string') {
    throw new AdapterError('INVALID_RAW_MESSAGE', '原始消息缺少字符串 senderNickname');
  }
  const files = message.thumbnailFiles ?? [];
  if (!Array.isArray(files) || files.some((file) => typeof file !== 'string' || file.length === 0)) {
    throw new AdapterError('INVALID_RAW_MESSAGE', '原始消息的 thumbnailFiles 必须是文件路径数组');
  }
  if (files.length > MAX_ATTACHMENTS) {
    throw new AdapterError(
      'TOO_MANY_ATTACHMENTS',
      `一次反馈最多 ${MAX_ATTACHMENTS} 个缩略图`,
    );
  }
  return {
    messageTimeMs: message.messageTimeMs,
    content: message.content,
    thumbnailFiles: [...files],
    groupExternalId: message.groupExternalId,
    senderGroupId: message.senderGroupId,
  };
}

/**
 * 把一组属于同一次投递的原始消息归一化成设计里的一次反馈。
 * 归并后的 externalId 取组内第一条消息的 id；同群同人的后续消息按时间顺序拼接。
 *
 * @param {unknown[]} rawMessages
 * @param {{ logger?: { event: (name: string, fields?: Record<string, unknown>) => string } }} [options]
 */
export function normalizeMergedMessages(rawMessages, options = {}) {
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    throw new AdapterError('INVALID_RAW_MESSAGE', '没有可归一化的原始消息');
  }
  const messages = rawMessages.map(validateRawMessage);
  const firstRaw = /** @type {Record<string, unknown>} */ (rawMessages[0]);
  const first = messages[0];
  const externalId = buildExternalId(firstRaw);

  const contentText = messages
    .map((message) => message.content)
    .filter((value) => value.length > 0)
    .join('\n');
  if (contentText.length === 0) {
    throw new AdapterError(
      'EMPTY_CONTENT',
      '归并后没有文字正文；仅图片消息的正文口径未定，不编造占位文本',
    );
  }

  const thumbnailFiles = messages.flatMap((message) => message.thumbnailFiles);
  if (thumbnailFiles.length > MAX_ATTACHMENTS) {
    throw new AdapterError(
      'TOO_MANY_ATTACHMENTS',
      `一次反馈最多 ${MAX_ATTACHMENTS} 个缩略图`,
    );
  }

  const content = truncateContent(contentText, options.logger);
  const rawContentType = thumbnailFiles.length > 0 ? 'mixed' : 'text';
  const receivedAt = new Date(first.messageTimeMs).toISOString();

  return {
    externalId,
    groupExternalId: first.groupExternalId,
    senderName: /** @type {Record<string, unknown>} */ (firstRaw).senderNickname,
    senderGroupId: first.senderGroupId,
    senderContact: selectSenderContact(
      /** @type {{ senderAlias?: unknown, senderWxid?: unknown }} */ (firstRaw),
    ),
    content,
    rawContentType,
    receivedAt,
    thumbnailFiles,
  };
}

/**
 * 归一化：把一条原始消息映射成设计里的一次反馈。
 *
 * @param {unknown} raw
 * @param {{ logger?: { event: (name: string, fields?: Record<string, unknown>) => string } }} [options]
 */
export function normalizeRawMessage(raw, options = {}) {
  return normalizeMergedMessages([raw], options);
}
