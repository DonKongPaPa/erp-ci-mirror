import { readFile } from 'node:fs/promises';
import path from 'node:path';

/** 一期只收明文缩略图 jpeg/png/webp；wxgf 原图不转码（设计「本地轮询读群」）。 */
const THUMBNAIL_MIME_TYPES = Object.freeze({
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
});

const CONFLICT_SUCCESS_REASONS = new Set([
  'OPERATION_CONFLICT',
  'FEEDBACK_ALREADY_RECORDED',
]);

const RETRYABLE_STATUS = new Set([408, 425, 429]);

function retryableStatus(status) {
  return RETRYABLE_STATUS.has(status) || status >= 500;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function errorReasonOf(body) {
  const reason = body?.error?.reason;
  return typeof reason === 'string' && reason.length > 0 ? reason : undefined;
}

/**
 * 调用 S3 机器上传端点与 S4 投递端点。凭据只从参数（部署环境）来，不进日志；
 * 返回结构化结果，不把响应体、请求体或原始错误信息向上抛成可日志文本。
 *
 * @param {{
 *   apiBaseUrl: string,
 *   apiKey: string,
 *   fetchImpl?: typeof fetch,
 *   readFileImpl?: typeof readFile,
 * }} options
 */
export function createDeliveryClient({
  apiBaseUrl,
  apiKey,
  fetchImpl = globalThis.fetch,
  readFileImpl = readFile,
}) {
  const baseUrl = apiBaseUrl.replace(/\/+$/u, '');

  /**
   * 上传一张明文缩略图，成功返回 S3 的 attachmentId。
   *
   * @param {string} filePath
   */
  async function uploadAttachment(filePath) {
    const extension = path.extname(filePath).toLowerCase();
    const mimeType = THUMBNAIL_MIME_TYPES[extension];
    if (!mimeType) {
      return {
        ok: false,
        errorCode: 'UNSUPPORTED_THUMBNAIL_TYPE',
        retryable: false,
      };
    }
    let bytes;
    try {
      bytes = await readFileImpl(filePath);
    } catch {
      return { ok: false, errorCode: 'ATTACHMENT_READ_FAILED', retryable: false };
    }
    const form = new FormData();
    form.append(
      'file',
      new File([bytes], path.basename(filePath), { type: mimeType }),
    );
    let response;
    try {
      response = await fetchImpl(`${baseUrl}/quality/feedback-files`, {
        method: 'POST',
        headers: { 'x-api-key': apiKey },
        body: form,
      });
    } catch {
      return { ok: false, errorCode: 'NETWORK_ERROR', retryable: true };
    }
    if (response.ok) {
      const body = await readJson(response);
      const attachmentId = body?.data?.attachmentId ?? body?.data?.id;
      if (typeof attachmentId === 'string' && attachmentId.length > 0) {
        return {
          ok: true,
          attachmentId,
          status: response.status,
        };
      }
      return {
        ok: false,
        errorCode: 'INVALID_RESPONSE',
        retryable: false,
        status: response.status,
      };
    }
    const reason = errorReasonOf(await readJson(response));
    return {
      ok: false,
      errorCode: `HTTP_${response.status}`,
      retryable: retryableStatus(response.status),
      status: response.status,
      ...(reason === undefined ? {} : { reason }),
    };
  }

  /**
   * 投递到 POST /api/quality/intake。请求体必须传入已序列化字符串，
   * 重发时原样发送，保证逐字节相同。
   *
   * @param {{ idempotencyKey: string, body: string }} input
   */
  async function postIntake({ idempotencyKey, body }) {
    let response;
    try {
      response = await fetchImpl(`${baseUrl}/quality/intake`, {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'Idempotency-Key': idempotencyKey,
          'content-type': 'application/json',
        },
        body,
      });
    } catch {
      return { ok: false, errorCode: 'NETWORK_ERROR', retryable: true };
    }
    if (response.ok) {
      return {
        ok: true,
        outcome: 'created',
        status: response.status,
      };
    }
    const reason = errorReasonOf(await readJson(response));
    if (
      response.status === 409 &&
      reason !== undefined &&
      CONFLICT_SUCCESS_REASONS.has(reason)
    ) {
      return {
        ok: true,
        outcome: 'conflict_accepted',
        status: response.status,
        reason,
      };
    }
    return {
      ok: false,
      errorCode: `HTTP_${response.status}`,
      retryable: retryableStatus(response.status),
      status: response.status,
      ...(reason === undefined ? {} : { reason }),
    };
  }

  return { uploadAttachment, postIntake };
}
