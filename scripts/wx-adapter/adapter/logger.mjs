/**
 * 适配器日志：设计的安全节写死日志不记 API 密钥 / 回调 token、消息正文、
 * 发件人昵称与微信号、附件内容。这里用字段白名单落地，不提供任意对象日志。
 */

/** 允许写进日志的字段与类型。新增字段必须在这里显式登记。 */
const SAFE_FIELDS = Object.freeze({
  count: 'number',
  status: 'number',
  fromLength: 'number',
  toLength: 'number',
  fileCount: 'number',
  windowMs: 'number',
  pollIntervalMs: 'number',
  ready: 'number',
  enqueued: 'number',
  deliveries: 'number',
  dead: 'number',
  attempts: 'number',
  attempt: 'number',
  maxAttempts: 'number',
  delayMs: 'number',
  externalIdLength: 'number',
  readCount: 'number',
  readyCount: 'number',
  enqueuedCount: 'number',
  deliveredCount: 'number',
  failedCount: 'number',
  duplicateCount: 'number',
  durationMs: 'number',
  errorCode: 'code',
  reason: 'code',
  outcome: 'code',
  retryable: 'boolean',
  replayed: 'boolean',
  truncated: 'boolean',
});

const EVENT_NAME = /^[a-z][a-z0-9_]{0,63}$/u;
const SAFE_CODE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/u;
const SAFE_ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/u;

/**
 * @param {unknown} value
 * @param {'number' | 'code' | 'boolean'} type
 */
function acceptValue(value, type) {
  if (type === 'number') {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  }
  if (type === 'boolean') {
    return typeof value === 'boolean' ? value : undefined;
  }
  return typeof value === 'string' && SAFE_CODE.test(value) ? value : undefined;
}

/**
 * 安全的错误码：只接受 `AdapterError` 这类大写错误码，其余一律 UNKNOWN_ERROR。
 * 不读取 error.message —— 原始错误文本里可能带着请求体或凭据。
 *
 * @param {unknown} error
 * @returns {string}
 */
export function safeErrorCode(error) {
  if (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string' &&
    SAFE_ERROR_CODE.test(error.code)
  ) {
    return error.code;
  }
  return 'UNKNOWN_ERROR';
}

/**
 * @param {{ sink?: (line: string) => void, now?: () => Date | number }} [options]
 */
export function createLogger(options = {}) {
  const sink =
    options.sink ?? ((line) => process.stdout.write(`${line}\n`));
  const now = options.now ?? (() => new Date());

  return {
    /**
     * @param {string} name
     * @param {Record<string, unknown>} [fields]
     */
    event(name, fields = {}) {
      const timestamp = now();
      const record = {
        at: new Date(timestamp).toISOString(),
        event: typeof name === 'string' && EVENT_NAME.test(name) ? name : 'invalid_event',
      };
      for (const [key, value] of Object.entries(fields ?? {})) {
        const type = SAFE_FIELDS[key];
        if (type === undefined) continue;
        const accepted = acceptValue(value, type);
        if (accepted !== undefined) record[key] = accepted;
      }
      const line = JSON.stringify(record);
      sink(line);
      return line;
    },
  };
}
