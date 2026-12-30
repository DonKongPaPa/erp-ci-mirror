import { DEFAULT_RETRY_POLICY } from './config.mjs';
import { AdapterError } from './errors.mjs';
import { safeErrorCode } from './logger.mjs';
import { takeReadyGroups } from './merge.mjs';
import { buildIdempotencyKey, serializeIntakeRequestBody } from './request.mjs';

const DEFAULT_MAX_DELIVERED_IDS = 500;

/**
 * 指数退避：第 1 次失败后 baseDelayMs，之后翻倍，封顶 maxDelayMs。
 *
 * @param {number} attempts 已经是第几次失败（从 1 开始）
 * @param {{ baseDelayMs: number, maxDelayMs: number }} policy
 */
export function retryDelayMs(attempts, policy = DEFAULT_RETRY_POLICY) {
  const exponent = Math.max(0, attempts - 1);
  return Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** exponent);
}

function normalizeRetryPolicy(policy) {
  return {
    maxAttempts: policy?.maxAttempts ?? DEFAULT_RETRY_POLICY.maxAttempts,
    baseDelayMs: policy?.baseDelayMs ?? DEFAULT_RETRY_POLICY.baseDelayMs,
    maxDelayMs: policy?.maxDelayMs ?? DEFAULT_RETRY_POLICY.maxDelayMs,
  };
}

function rememberDelivered(ledger, externalId) {
  const delivered = ledger.state.deliveredExternalIds;
  if (!delivered.includes(externalId)) delivered.push(externalId);
  const maxIds =
    typeof ledger.maxDeliveredIds === 'number'
      ? ledger.maxDeliveredIds
      : DEFAULT_MAX_DELIVERED_IDS;
  while (delivered.length > maxIds) delivered.shift();
}

function removeDelivery(ledger, externalId) {
  ledger.state.deliveries = ledger.state.deliveries.filter(
    (entry) => entry.externalId !== externalId,
  );
}

/**
 * 失败：可重试且没到上限就排下一次退避；否则移出待发账、记一条 dead 日志。
 *
 * @param {{
 *   ledger: { state: Record<string, unknown[]>, save: () => Promise<void> },
 *   entry: Record<string, unknown>,
 *   result: { errorCode?: unknown, retryable?: unknown },
 *   logger: { event: (name: string, fields?: Record<string, unknown>) => string },
 *   nowMs: number,
 *   retryPolicy: { maxAttempts: number, baseDelayMs: number, maxDelayMs: number },
 * }} input
 */
async function handleDeliveryFailure({
  ledger,
  entry,
  result,
  logger,
  nowMs,
  retryPolicy,
}) {
  const errorCode =
    typeof result.errorCode === 'string' ? result.errorCode : 'UNKNOWN_ERROR';
  entry.attempts = Number(entry.attempts ?? 0) + 1;
  entry.lastErrorCode = errorCode;
  const retryable = result.retryable === true;

  if (retryable && entry.attempts < retryPolicy.maxAttempts) {
    const delayMs = retryDelayMs(entry.attempts, retryPolicy);
    entry.nextAttemptAt = nowMs + delayMs;
    await ledger.save();
    logger.event('delivery_retry_scheduled', {
      attempt: entry.attempts,
      maxAttempts: retryPolicy.maxAttempts,
      delayMs,
      errorCode,
    });
    return 'retried';
  }

  removeDelivery(ledger, String(entry.externalId));
  ledger.state.dead.push({
    externalId: entry.externalId,
    errorCode,
    attempts: entry.attempts,
  });
  await ledger.save();
  logger.event('delivery_failed', {
    attempt: entry.attempts,
    errorCode,
    retryable,
  });
  return 'failed';
}

async function deliverEntry({
  ledger,
  entry,
  client,
  logger,
  nowMs,
  retryPolicy,
}) {
  const feedback = entry.feedback;
  const thumbnailFiles = Array.isArray(feedback.thumbnailFiles)
    ? feedback.thumbnailFiles
    : [];

  // 已经上传过的附件记在账本里，重试不重复上传（避免留下孤儿文件）。
  while (entry.attachmentIds.length < thumbnailFiles.length) {
    const nextFile = thumbnailFiles[entry.attachmentIds.length];
    const uploaded = await client.uploadAttachment(nextFile);
    if (uploaded.ok !== true) {
      return handleDeliveryFailure({
        ledger,
        entry,
        result: uploaded,
        logger,
        nowMs,
        retryPolicy,
      });
    }
    entry.attachmentIds.push(uploaded.attachmentId);
    await ledger.save();
  }

  // 请求体只生成一次并落在账本里；之后重发原样使用，保证逐字节相同。
  if (entry.body === null) {
    entry.body = serializeIntakeRequestBody(feedback, entry.attachmentIds);
    await ledger.save();
  }

  const delivered = await client.postIntake({
    idempotencyKey: entry.idempotencyKey,
    body: entry.body,
  });
  if (delivered.ok === true) {
    removeDelivery(ledger, String(entry.externalId));
    rememberDelivered(ledger, String(entry.externalId));
    await ledger.save();
    logger.event('delivery_accepted', {
      outcome: delivered.outcome,
      status: delivered.status,
      ...(delivered.reason === undefined ? {} : { reason: delivered.reason }),
    });
    return 'delivered';
  }
  return handleDeliveryFailure({
    ledger,
    entry,
    result: delivered,
    logger,
    nowMs,
    retryPolicy,
  });
}

/**
 * 处理所有到点的待发条目（串行，避免并发读同一状态）。
 *
 * @param {{
 *   ledger: any,
 *   client: { uploadAttachment: Function, postIntake: Function },
 *   logger: { event: (name: string, fields?: Record<string, unknown>) => string },
 *   nowMs: number,
 *   retryPolicy?: Partial<{ maxAttempts: number, baseDelayMs: number, maxDelayMs: number }>,
 * }} input
 */
export async function processPendingDeliveries({
  ledger,
  client,
  logger,
  nowMs,
  retryPolicy,
}) {
  const policy = normalizeRetryPolicy(retryPolicy);
  const due = ledger.state.deliveries.filter(
    (entry) => entry.nextAttemptAt <= nowMs,
  );
  const summary = { delivered: 0, failed: 0, retried: 0 };
  for (const entry of due) {
    const outcome = await deliverEntry({
      ledger,
      entry,
      client,
      logger,
      nowMs,
      retryPolicy: policy,
    });
    summary[outcome] += 1;
  }
  return summary;
}

/**
 * 一轮轮询：读原始消息 → 位点与缓冲落账 → 窗口到的组归并入待发账 → 处理到点条目。
 *
 * @param {{
 *   source: { readNewMessages: (args: { checkpoint: unknown }) => Promise<unknown> },
 *   ledger: any,
 *   client: { uploadAttachment: Function, postIntake: Function },
 *   logger: { event: (name: string, fields?: Record<string, unknown>) => string },
 *   nowMs: number,
 *   mergeWindowMs: number,
 *   retryPolicy?: Partial<{ maxAttempts: number, baseDelayMs: number, maxDelayMs: number }>,
 * }} input
 */
export async function runPollCycle({
  source,
  ledger,
  client,
  logger,
  nowMs,
  mergeWindowMs,
  retryPolicy,
}) {
  let result;
  try {
    result = await source.readNewMessages({ checkpoint: ledger.state.checkpoint });
  } catch (error) {
    logger.event('poll_failed', { errorCode: safeErrorCode(error) });
    throw error;
  }
  if (
    result === null ||
    typeof result !== 'object' ||
    !Array.isArray(result.messages)
  ) {
    throw new AdapterError(
      'INVALID_RAW_SOURCE_RESULT',
      '原始消息源返回的结果缺少 messages 数组',
    );
  }

  // 先在一份合并后的副本上做归并，抛错时账本状态不变（下一轮按原位点重读）。
  const combined = [...ledger.state.buffer, ...result.messages];
  const { ready, remainingBuffer } = takeReadyGroups(combined, {
    windowMs: mergeWindowMs,
    nowMs,
    logger,
  });

  ledger.state.buffer = remainingBuffer;
  if (Object.prototype.hasOwnProperty.call(result, 'nextCheckpoint')) {
    ledger.state.checkpoint = result.nextCheckpoint;
  }

  const known = new Set([
    ...ledger.state.deliveries.map((entry) => entry.externalId),
    ...ledger.state.deliveredExternalIds,
  ]);
  let enqueued = 0;
  let duplicates = 0;
  for (const feedback of ready) {
    if (known.has(feedback.externalId)) {
      duplicates += 1;
      continue;
    }
    ledger.state.deliveries.push({
      externalId: feedback.externalId,
      idempotencyKey: buildIdempotencyKey(feedback.externalId),
      feedback,
      attachmentIds: [],
      body: null,
      attempts: 0,
      nextAttemptAt: nowMs,
      lastErrorCode: null,
    });
    known.add(feedback.externalId);
    enqueued += 1;
  }
  await ledger.save();

  if (duplicates > 0) {
    logger.event('delivery_duplicate_skipped', { duplicateCount: duplicates });
  }

  const processed = await processPendingDeliveries({
    ledger,
    client,
    logger,
    nowMs,
    retryPolicy,
  });
  await ledger.save();
  return {
    readCount: result.messages.length,
    readyCount: ready.length,
    enqueuedCount: enqueued,
    ...processed,
  };
}
