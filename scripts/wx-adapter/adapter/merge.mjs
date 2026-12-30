import { DEFAULT_MERGE_WINDOW_SECONDS } from './config.mjs';
import { AdapterError } from './errors.mjs';
import { normalizeMergedMessages } from './normalize.mjs';

/**
 * 按「同群 + 同群内标识」分组；同一组内相邻两条消息的间隔 ≤ windowMs 才归并，
 * 间隔大于 windowMs 就是新的一次反馈。时间相同时保持输入顺序。
 *
 * @param {unknown[]} rawMessages
 * @param {{ windowMs: number }} options
 * @returns {Array<{ key: string, messages: unknown[], firstTimeMs: number, lastTimeMs: number }>}
 */
export function groupRawMessages(rawMessages, { windowMs }) {
  if (!Array.isArray(rawMessages)) {
    throw new AdapterError('INVALID_RAW_MESSAGE', '待归并的原始消息不是数组');
  }
  if (typeof windowMs !== 'number' || !Number.isFinite(windowMs) || windowMs < 0) {
    throw new AdapterError('INVALID_CONFIG', '归并时间窗必须是非负毫秒数');
  }

  const sorted = rawMessages
    .map((message, index) => ({ message, index }))
    .sort((left, right) => {
      const leftTime = /** @type {{ messageTimeMs?: unknown }} */ (left.message).messageTimeMs;
      const rightTime = /** @type {{ messageTimeMs?: unknown }} */ (right.message).messageTimeMs;
      if (typeof leftTime !== 'number' || typeof rightTime !== 'number') return 0;
      return leftTime - rightTime || left.index - right.index;
    });

  /** @type {Map<string, { key: string, messages: unknown[], firstTimeMs: number, lastTimeMs: number }>} */
  const latestByKey = new Map();
  /** @type {Array<{ key: string, messages: unknown[], firstTimeMs: number, lastTimeMs: number }>} */
  const groups = [];

  for (const entry of sorted) {
    const message = /** @type {Record<string, unknown>} */ (entry.message);
    if (
      typeof message.groupExternalId !== 'string' ||
      message.groupExternalId.trim().length === 0 ||
      typeof message.senderGroupId !== 'string' ||
      message.senderGroupId.trim().length === 0
    ) {
      throw new AdapterError(
        'INVALID_EXTERNAL_ID_PARTS',
        '原始消息缺少 groupExternalId 或 senderGroupId，无法归并',
      );
    }
    if (typeof message.messageTimeMs !== 'number' || !Number.isFinite(message.messageTimeMs)) {
      throw new AdapterError('INVALID_RAW_MESSAGE', '原始消息缺少合法的 messageTimeMs');
    }
    const key = `${message.groupExternalId}\u0000${message.senderGroupId}`;
    const current = latestByKey.get(key);
    if (current && message.messageTimeMs - current.lastTimeMs <= windowMs) {
      current.messages.push(entry.message);
      current.lastTimeMs = message.messageTimeMs;
      continue;
    }
    const group = {
      key,
      messages: [entry.message],
      firstTimeMs: message.messageTimeMs,
      lastTimeMs: message.messageTimeMs,
    };
    latestByKey.set(key, group);
    groups.push(group);
  }
  return groups;
}

/**
 * 归并客户在群里连发的文字与图片，输出一次反馈数组。
 *
 * @param {unknown[]} rawMessages
 * @param {{ windowMs?: number, logger?: { event: (name: string, fields?: Record<string, unknown>) => string } }} [options]
 */
export function mergeRawMessages(rawMessages, options = {}) {
  const windowMs =
    options.windowMs ?? DEFAULT_MERGE_WINDOW_SECONDS * 1_000;
  return groupRawMessages(rawMessages, { windowMs }).map((group) =>
    normalizeMergedMessages(group.messages, { logger: options.logger }),
  );
}

/**
 * 轮询缓冲的纯逻辑：输入已经读到的消息与当前时刻，输出窗口已到的反馈，
 * 以及仍留在缓冲里、等下一轮继续归并的原始消息。
 *
 * @param {unknown[]} buffer
 * @param {{
 *   windowMs?: number,
 *   nowMs: number,
 *   logger?: { event: (name: string, fields?: Record<string, unknown>) => string },
 * }} options
 */
export function takeReadyGroups(buffer, options) {
  const windowMs =
    options.windowMs ?? DEFAULT_MERGE_WINDOW_SECONDS * 1_000;
  const groups = groupRawMessages(buffer, { windowMs });
  const readyGroups = [];
  const pendingGroups = [];
  for (const group of groups) {
    if (options.nowMs - group.lastTimeMs >= windowMs) {
      readyGroups.push(group);
    } else {
      pendingGroups.push(group.messages);
    }
  }
  return {
    ready: readyGroups.map((group) =>
      normalizeMergedMessages(group.messages, { logger: options.logger }),
    ),
    remainingBuffer: pendingGroups.flat(),
  };
}
