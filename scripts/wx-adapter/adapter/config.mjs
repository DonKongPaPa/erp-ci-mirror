import os from 'node:os';
import path from 'node:path';

import { AdapterError } from './errors.mjs';

/** 归并时间窗默认值（秒）；主会话裁决做成配置项，默认 60 秒。 */
export const DEFAULT_MERGE_WINDOW_SECONDS = 60;
/** 轮询间隔默认值（秒）；设计只要求可配置，这个默认值可在部署环境覆盖。 */
export const DEFAULT_POLL_INTERVAL_SECONDS = 10;
/** 失败重试默认策略：指数退避、最多 5 次。 */
export const DEFAULT_RETRY_POLICY = Object.freeze({
  maxAttempts: 5,
  baseDelayMs: 1_000,
  maxDelayMs: 60_000,
});

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} name
 * @returns {string}
 */
function requiredEnv(env, name) {
  const value = env[name]?.trim();
  if (!value) {
    throw new AdapterError('INVALID_CONFIG', `缺少部署环境变量 ${name}`);
  }
  return value;
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} name
 * @param {number} fallback
 * @param {{ min?: number, integer?: boolean }} [options]
 */
function numberEnv(env, name, fallback, options = {}) {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || (options.integer && !Number.isInteger(value))) {
    throw new AdapterError('INVALID_CONFIG', `部署环境变量 ${name} 不是合法数字`);
  }
  if (options.min !== undefined && value < options.min) {
    throw new AdapterError('INVALID_CONFIG', `部署环境变量 ${name} 小于允许的最小值`);
  }
  return value;
}

/**
 * 从部署环境读配置。凭据只经环境注入（WX_ADAPTER_API_KEY），不读 config.yml、
 * 不落盘、不写进任何日志。
 *
 * @param {Record<string, string | undefined>} [env]
 */
export function loadConfigFromEnv(env = process.env) {
  const apiBaseUrl = requiredEnv(env, 'WX_ADAPTER_API_BASE_URL').replace(/\/+$/u, '');
  const apiKey = requiredEnv(env, 'WX_ADAPTER_API_KEY');
  const mergeWindowSeconds = numberEnv(
    env,
    'WX_ADAPTER_MERGE_WINDOW_SECONDS',
    DEFAULT_MERGE_WINDOW_SECONDS,
    { min: 0 },
  );
  const pollIntervalSeconds = numberEnv(
    env,
    'WX_ADAPTER_POLL_INTERVAL_SECONDS',
    DEFAULT_POLL_INTERVAL_SECONDS,
    { min: 0 },
  );
  const stateFilePath =
    env.WX_ADAPTER_STATE_FILE?.trim() ||
    path.join(env.HOME || os.homedir(), '.wx-adapter', 'state.json');

  return {
    apiBaseUrl,
    apiKey,
    stateFilePath,
    mergeWindowSeconds,
    mergeWindowMs: mergeWindowSeconds * 1_000,
    pollIntervalSeconds,
    retry: {
      maxAttempts: numberEnv(
        env,
        'WX_ADAPTER_MAX_ATTEMPTS',
        DEFAULT_RETRY_POLICY.maxAttempts,
        { min: 1, integer: true },
      ),
      baseDelayMs: numberEnv(
        env,
        'WX_ADAPTER_RETRY_BASE_MS',
        DEFAULT_RETRY_POLICY.baseDelayMs,
        { min: 0 },
      ),
      maxDelayMs: numberEnv(
        env,
        'WX_ADAPTER_RETRY_MAX_MS',
        DEFAULT_RETRY_POLICY.maxDelayMs,
        { min: 0 },
      ),
    },
  };
}
