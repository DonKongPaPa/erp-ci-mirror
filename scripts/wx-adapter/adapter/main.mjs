#!/usr/bin/env node
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { createDeliveryClient } from './client.mjs';
import { DEFAULT_RETRY_POLICY, loadConfigFromEnv } from './config.mjs';
import { FileLedger } from './ledger.mjs';
import { createLogger, safeErrorCode } from './logger.mjs';
import { runPollCycle } from './pipeline.mjs';
import {
  RAW_READER_NOT_IMPLEMENTED,
  createLocalWeChatRawSource,
} from './raw-source.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 适配器骨架入口：读部署环境配置、打开待发账、接桩的本地读取源，按配置间隔轮询。
 * 当前真实读取层是桩，第一次读就会抛 RAW_READER_NOT_IMPLEMENTED 并以非零退出；
 * 这是有意的 —— 不许拿假数据冒充真机读取。
 */
export async function main() {
  const config = loadConfigFromEnv(process.env);
  const logger = createLogger();
  const ledger = new FileLedger({ filePath: config.stateFilePath });
  await ledger.load();
  const client = createDeliveryClient({
    apiBaseUrl: config.apiBaseUrl,
    apiKey: config.apiKey,
  });
  const source = createLocalWeChatRawSource();
  const retryPolicy = config.retry ?? DEFAULT_RETRY_POLICY;

  let stopping = false;
  process.once('SIGTERM', () => {
    stopping = true;
  });
  process.once('SIGINT', () => {
    stopping = true;
  });

  while (!stopping) {
    const nowMs = Date.now();
    try {
      await runPollCycle({
        source,
        ledger,
        client,
        logger,
        nowMs,
        mergeWindowMs: config.mergeWindowMs,
        retryPolicy,
      });
    } catch (error) {
      if (/** @type {{ code?: unknown }} */ (error)?.code === RAW_READER_NOT_IMPLEMENTED) {
        throw error;
      }
      logger.event('poll_failed', { errorCode: safeErrorCode(error) });
    }
    await sleep(config.pollIntervalSeconds * 1_000);
  }
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(path.resolve(invokedPath)).href) {
  main().catch((error) => {
    const code = safeErrorCode(error);
    console.error(`[wx-adapter] 启动或轮询失败：${code}`);
    if (code === RAW_READER_NOT_IMPLEMENTED) {
      console.error('[wx-adapter] 真实读取层未接入，需要真机样本后补 raw-source.mjs。');
    }
    process.exitCode = 1;
  });
}
