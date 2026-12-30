import { createHash } from 'node:crypto';

import { AdapterError } from './errors.mjs';
import { MAX_ATTACHMENTS } from './normalize.mjs';

/**
 * 由同一条消息确定性地生成 `Idempotency-Key`：重发逐字节相同。
 * 用 externalId 的 SHA-256 十六进制摘要，避免把非 ASCII 字符放进 HTTP 头。
 *
 * @param {string} externalId
 * @returns {string}
 */
export function buildIdempotencyKey(externalId) {
  if (typeof externalId !== 'string' || externalId.length === 0) {
    throw new AdapterError('INVALID_EXTERNAL_ID_PARTS', '缺少 externalId，无法生成幂等键');
  }
  return `wx-${createHash('sha256').update(externalId, 'utf8').digest('hex')}`;
}

/**
 * 投递请求体：字段顺序固定，生成物可重复；不带客户名、产品、型号、批次
 * （第一版留空由人补），也不带 ownerId / status。
 *
 * @param {{
 *   externalId: string,
 *   groupExternalId: string,
 *   senderName: string,
 *   senderGroupId: string,
 *   senderContact: string | null,
 *   content: string,
 *   rawContentType: string,
 *   receivedAt: string,
 * }} feedback
 * @param {string[]} [attachmentIds]
 */
export function buildIntakeRequestBody(feedback, attachmentIds = []) {
  if (!Array.isArray(attachmentIds)) {
    throw new AdapterError('INVALID_RAW_MESSAGE', 'attachmentIds 不是数组');
  }
  if (attachmentIds.length > MAX_ATTACHMENTS) {
    throw new AdapterError(
      'TOO_MANY_ATTACHMENTS',
      `一次反馈最多 ${MAX_ATTACHMENTS} 个附件`,
    );
  }
  if (attachmentIds.some((id) => typeof id !== 'string' || id.length === 0)) {
    throw new AdapterError('INVALID_RAW_MESSAGE', 'attachmentIds 含空标识');
  }
  return {
    channel: 'wechat',
    externalId: feedback.externalId,
    senderName: feedback.senderName,
    ...(feedback.senderContact ? { senderContact: feedback.senderContact } : {}),
    senderGroupId: feedback.senderGroupId,
    groupExternalId: feedback.groupExternalId,
    content: feedback.content,
    contentType: feedback.rawContentType,
    receivedAt: feedback.receivedAt,
    ...(attachmentIds.length > 0 ? { attachmentIds: [...attachmentIds] } : {}),
  };
}

/**
 * @param {Parameters<typeof buildIntakeRequestBody>[0]} feedback
 * @param {string[]} [attachmentIds]
 * @returns {string}
 */
export function serializeIntakeRequestBody(feedback, attachmentIds = []) {
  return JSON.stringify(buildIntakeRequestBody(feedback, attachmentIds));
}
