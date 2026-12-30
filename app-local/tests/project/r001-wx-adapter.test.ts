// @vitest-environment node
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { AdapterError } from '../../../scripts/wx-adapter/adapter/errors.mjs';
import { createLogger, safeErrorCode } from '../../../scripts/wx-adapter/adapter/logger.mjs';
import {
  MAX_ATTACHMENTS,
  MAX_CONTENT_LENGTH,
  MAX_EXTERNAL_ID_LENGTH,
  buildExternalId,
  normalizeRawMessage,
  selectSenderContact,
} from '../../../scripts/wx-adapter/adapter/normalize.mjs';
import {
  mergeRawMessages,
  takeReadyGroups,
} from '../../../scripts/wx-adapter/adapter/merge.mjs';
import {
  buildIdempotencyKey,
  buildIntakeRequestBody,
  serializeIntakeRequestBody,
} from '../../../scripts/wx-adapter/adapter/request.mjs';
import {
  DEFAULT_MERGE_WINDOW_SECONDS,
  loadConfigFromEnv,
} from '../../../scripts/wx-adapter/adapter/config.mjs';
import {
  RAW_READER_NOT_IMPLEMENTED,
  createLocalWeChatRawSource,
} from '../../../scripts/wx-adapter/adapter/raw-source.mjs';
import { FileLedger } from '../../../scripts/wx-adapter/adapter/ledger.mjs';
import { createDeliveryClient } from '../../../scripts/wx-adapter/adapter/client.mjs';
import {
  retryDelayMs,
  runPollCycle,
} from '../../../scripts/wx-adapter/adapter/pipeline.mjs';

/**
 * R-001 S2：本地轮询读群适配器的纯逻辑与骨架。
 *
 * 全部使用自造数据（grp-demo-01、客户甲、wx-alias-demo）；真实读取本地库的一层是
 * 明确抛错的桩，测试证明它不返回任何消息。这里只测不依赖本地库格式的归一化、归并、
 * externalId 与 Idempotency-Key、待发账与重试、两种 409 当成功、停用日志泄漏。
 */

const TEMP_PREFIX = 'r001-wx-adapter-';
const tempDirectories: string[] = [];
const makeTempDirectory = (): string => {
  const directory = mkdtempSync(path.join(tmpdir(), TEMP_PREFIX));
  tempDirectories.push(directory);
  return directory;
};

afterEach(() => {
  for (const directory of tempDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

const captureLogger = () => {
  const lines: string[] = [];
  const logger = createLogger({
    sink: (line: string) => lines.push(line),
    now: () => new Date(0),
  });
  return { logger, lines };
};

const baseRaw = (overrides: Record<string, unknown> = {}) => ({
  groupExternalId: 'grp-demo-01@chatroom',
  readGroupNo: 'demo',
  serverId: 'srv-1',
  senderNickname: '客户甲',
  senderGroupId: 'member-demo-01',
  senderAlias: 'wx-alias-demo',
  senderWxid: 'wxid-demo',
  content: '尺寸超差',
  messageTimeMs: Date.parse('2026-12-23T02:30:00.000Z'),
  thumbnailFiles: [],
  ...overrides,
});

describe('R-001 S2 归一化', () => {
  it('把一条原始消息映射成设计里的一次反馈，群 id 原样保留 @chatroom', () => {
    const { logger, lines } = captureLogger();
    const feedback = normalizeRawMessage(
      baseRaw({ thumbnailFiles: ['/tmp/demo-thumb-1.jpg'] }),
      { logger },
    );

    expect(feedback).toEqual({
      externalId: 'wt:demo:grp-demo-01@chatroom:srv-1',
      groupExternalId: 'grp-demo-01@chatroom',
      senderName: '客户甲',
      senderGroupId: 'member-demo-01',
      senderContact: 'wx-alias-demo',
      content: '尺寸超差',
      rawContentType: 'mixed',
      receivedAt: '2026-12-23T02:30:00.000Z',
      thumbnailFiles: ['/tmp/demo-thumb-1.jpg'],
    });
    expect(lines).toEqual([]);
  });

  it('微信号优先取 alias，alias 为空串、空白或缺失时回退 wxid', () => {
    expect(
      selectSenderContact({ senderAlias: 'wx-alias-demo', senderWxid: 'wxid-demo' }),
    ).toBe('wx-alias-demo');
    expect(selectSenderContact({ senderAlias: '', senderWxid: 'wxid-demo' })).toBe(
      'wxid-demo',
    );
    expect(selectSenderContact({ senderAlias: '   ', senderWxid: 'wxid-demo' })).toBe(
      'wxid-demo',
    );
    expect(selectSenderContact({ senderAlias: undefined, senderWxid: 'wxid-demo' })).toBe(
      'wxid-demo',
    );
    expect(selectSenderContact({ senderAlias: null, senderWxid: 'wxid-demo' })).toBe(
      'wxid-demo',
    );
    expect(selectSenderContact({ senderAlias: '', senderWxid: '' })).toBeNull();

    const fallback = normalizeRawMessage(
      baseRaw({ senderAlias: '', senderWxid: 'wxid-demo' }),
    );
    expect(fallback.senderContact).toBe('wxid-demo');
  });

  it('正文恰好 8000 不截断、不记日志；8001 截到 8000 并记一条不含正文的日志', () => {
    const { logger, lines } = captureLogger();
    const exactlyLimit = '甲'.repeat(MAX_CONTENT_LENGTH);
    normalizeRawMessage(baseRaw({ content: exactlyLimit }), { logger });
    expect(lines).toEqual([]);

    const overLimit = '乙'.repeat(MAX_CONTENT_LENGTH + 1);
    const feedback = normalizeRawMessage(baseRaw({ content: overLimit }), { logger });
    expect(feedback.content).toHaveLength(MAX_CONTENT_LENGTH);
    expect(feedback.content).toBe('乙'.repeat(MAX_CONTENT_LENGTH));
    expect(lines).toHaveLength(1);
    const record = JSON.parse(lines[0]) as Record<string, unknown>;
    expect(record).toMatchObject({
      event: 'content_truncated',
      fromLength: MAX_CONTENT_LENGTH + 1,
      toLength: MAX_CONTENT_LENGTH,
    });
    expect(lines[0]).not.toContain('乙乙乙');
  });

  it('serverId、读群号或群内标识缺失时明确抛错，不在纯逻辑里编造回退', () => {
    for (const field of ['serverId', 'readGroupNo', 'senderGroupId']) {
      expect(() =>
        normalizeRawMessage(baseRaw({ [field]: '' })),
      ).toThrowError(AdapterError);
      try {
        normalizeRawMessage(baseRaw({ [field]: '' }));
      } catch (error) {
        expect((error as AdapterError).code).toBe('INVALID_EXTERNAL_ID_PARTS');
      }
    }
  });

  it('只有图片没有文字时不编造占位正文，明确以 EMPTY_CONTENT 拒绝', () => {
    try {
      normalizeRawMessage(
        baseRaw({ content: '', thumbnailFiles: ['/tmp/demo-thumb-1.png'] }),
      );
      throw new Error('预期抛错');
    } catch (error) {
      expect((error as AdapterError).code).toBe('EMPTY_CONTENT');
    }
  });

  it('超过 10 张缩略图明确拒绝，不静默丢弃', () => {
    const files = Array.from(
      { length: MAX_ATTACHMENTS + 1 },
      (_value, index) => `/tmp/demo-thumb-${index}.jpg`,
    );
    try {
      normalizeRawMessage(baseRaw({ thumbnailFiles: files }));
      throw new Error('预期抛错');
    } catch (error) {
      expect((error as AdapterError).code).toBe('TOO_MANY_ATTACHMENTS');
    }
  });
});

describe('R-001 S2 部署环境配置', () => {
  it('凭据只从部署环境读取，缺失时明确报错且不回显任何环境值', () => {
    try {
      loadConfigFromEnv({
        WX_ADAPTER_API_BASE_URL: 'http://app.local/main/api',
      });
      throw new Error('预期抛错');
    } catch (error) {
      expect(error).toBeInstanceOf(AdapterError);
      expect((error as AdapterError).code).toBe('INVALID_CONFIG');
      expect((error as AdapterError).message).not.toContain('http://app.local');
    }

    const config = loadConfigFromEnv({
      WX_ADAPTER_API_BASE_URL: 'http://app.local/main/api/',
      WX_ADAPTER_API_KEY: 'sk-demo-not-real',
      WX_ADAPTER_STATE_FILE: '/tmp/r001-wx-demo-state.json',
    });
    expect(config.apiBaseUrl).toBe('http://app.local/main/api');
    expect(config.apiKey).toBe('sk-demo-not-real');
    expect(config.stateFilePath).toBe('/tmp/r001-wx-demo-state.json');
    expect(config.pollIntervalSeconds).toBe(10);
  });
});

describe('R-001 S2 externalId 与 Idempotency-Key', () => {
  it('externalId 按 wt:<读群号>:<群id>:<serverId> 确定性生成且不超过 128', () => {
    const raw = baseRaw();
    const first = buildExternalId(raw);
    expect(first).toBe('wt:demo:grp-demo-01@chatroom:srv-1');
    expect(buildExternalId(raw)).toBe(first);
    expect(first.length).toBeLessThanOrEqual(MAX_EXTERNAL_ID_LENGTH);

    const prefix = 'wt:demo:grp-demo-01@chatroom:';
    const exact = buildExternalId({
      ...raw,
      serverId: 's'.repeat(MAX_EXTERNAL_ID_LENGTH - prefix.length),
    });
    expect(exact).toHaveLength(MAX_EXTERNAL_ID_LENGTH);

    try {
      buildExternalId({
        ...raw,
        serverId: 's'.repeat(MAX_EXTERNAL_ID_LENGTH - prefix.length + 1),
      });
      throw new Error('预期抛错');
    } catch (error) {
      expect(error).toBeInstanceOf(AdapterError);
      expect((error as AdapterError).code).toBe('EXTERNAL_ID_TOO_LONG');
    }
  });

  it('Idempotency-Key 由同一条消息确定性生成、ASCII 安全、不同消息不同', () => {
    const externalId = 'wt:demo:grp-demo-01@chatroom:srv-1';
    const key = buildIdempotencyKey(externalId);
    expect(key).toBe(buildIdempotencyKey(externalId));
    expect(key).not.toBe(buildIdempotencyKey('wt:demo:grp-demo-01@chatroom:srv-2'));
    expect(key.startsWith('$')).toBe(false);
    expect(/^[\x21-\x7e]+$/u.test(key)).toBe(true);
    expect(key.length).toBeGreaterThan(16);
  });

  it('请求体由同一条消息与附件标识确定性生成，重发逐字节相同', () => {
    const feedback = normalizeRawMessage(
      baseRaw({ thumbnailFiles: ['/tmp/demo-thumb-1.jpg'] }),
    );
    const body = buildIntakeRequestBody(feedback, ['att-demo-1']);
    expect(body).toEqual({
      channel: 'wechat',
      externalId: 'wt:demo:grp-demo-01@chatroom:srv-1',
      senderName: '客户甲',
      senderContact: 'wx-alias-demo',
      senderGroupId: 'member-demo-01',
      groupExternalId: 'grp-demo-01@chatroom',
      content: '尺寸超差',
      contentType: 'mixed',
      receivedAt: '2026-12-23T02:30:00.000Z',
      attachmentIds: ['att-demo-1'],
    });
    expect(serializeIntakeRequestBody(feedback, ['att-demo-1'])).toBe(
      serializeIntakeRequestBody(feedback, ['att-demo-1']),
    );
    expect(serializeIntakeRequestBody(feedback, ['att-demo-1'])).toBe(
      JSON.stringify(body),
    );
  });
});

describe('R-001 S2 归并', () => {
  it('同群同人连发文字与图片归并成一次投递，externalId 取组内第一条', () => {
    const start = Date.parse('2026-12-23T02:30:00.000Z');
    const { logger } = captureLogger();
    const feedbacks = mergeRawMessages(
      [
        baseRaw({ messageTimeMs: start + 20_000, content: '装配不上', serverId: 'srv-3' }),
        baseRaw({
          messageTimeMs: start,
          content: '尺寸超差',
          serverId: 'srv-1',
        }),
        baseRaw({
          messageTimeMs: start + 10_000,
          content: '',
          serverId: 'srv-2',
          thumbnailFiles: ['/tmp/demo-thumb-1.jpg', '/tmp/demo-thumb-2.png'],
        }),
      ],
      { windowMs: DEFAULT_MERGE_WINDOW_SECONDS * 1000, logger },
    );

    expect(feedbacks).toHaveLength(1);
    expect(feedbacks[0]).toMatchObject({
      externalId: 'wt:demo:grp-demo-01@chatroom:srv-1',
      groupExternalId: 'grp-demo-01@chatroom',
      senderName: '客户甲',
      senderGroupId: 'member-demo-01',
      senderContact: 'wx-alias-demo',
      content: '尺寸超差\n装配不上',
      rawContentType: 'mixed',
      receivedAt: '2026-12-23T02:30:00.000Z',
      thumbnailFiles: ['/tmp/demo-thumb-1.jpg', '/tmp/demo-thumb-2.png'],
    });
  });

  it('时间窗边界：间隔恰好 N 秒合并，N 秒加 1 毫秒拆分', () => {
    const windowMs = 60_000;
    const start = Date.parse('2026-12-23T02:30:00.000Z');
    const atBoundary = mergeRawMessages(
      [
        baseRaw({ messageTimeMs: start, content: '第一条', serverId: 'srv-1' }),
        baseRaw({ messageTimeMs: start + windowMs, content: '第二条', serverId: 'srv-2' }),
      ],
      { windowMs },
    );
    expect(atBoundary).toHaveLength(1);
    expect(atBoundary[0].content).toBe('第一条\n第二条');

    const pastBoundary = mergeRawMessages(
      [
        baseRaw({ messageTimeMs: start, content: '第一条', serverId: 'srv-1' }),
        baseRaw({
          messageTimeMs: start + windowMs + 1,
          content: '第二条',
          serverId: 'srv-2',
        }),
      ],
      { windowMs },
    );
    expect(pastBoundary).toHaveLength(2);
    expect(pastBoundary.map((feedback) => feedback.externalId)).toEqual([
      'wt:demo:grp-demo-01@chatroom:srv-1',
      'wt:demo:grp-demo-01@chatroom:srv-2',
    ]);
  });

  it('不同发件人、不同群不归并；时间窗可配置（默认 60 秒）', () => {
    const start = Date.parse('2026-12-23T02:30:00.000Z');
    const differentSender = mergeRawMessages(
      [
        baseRaw({ messageTimeMs: start, senderGroupId: 'member-demo-01', serverId: 'srv-1' }),
        baseRaw({ messageTimeMs: start + 1_000, senderGroupId: 'member-demo-02', serverId: 'srv-2' }),
      ],
      { windowMs: 60_000 },
    );
    expect(differentSender).toHaveLength(2);

    const differentGroup = mergeRawMessages(
      [
        baseRaw({ messageTimeMs: start, groupExternalId: 'grp-demo-01@chatroom', serverId: 'srv-1' }),
        baseRaw({ messageTimeMs: start + 1_000, groupExternalId: 'grp-demo-02@chatroom', serverId: 'srv-2' }),
      ],
      { windowMs: 60_000 },
    );
    expect(differentGroup).toHaveLength(2);

    const customWindow = mergeRawMessages(
      [
        baseRaw({ messageTimeMs: start, content: '第一条', serverId: 'srv-1' }),
        baseRaw({ messageTimeMs: start + 5_000, content: '第二条', serverId: 'srv-2' }),
      ],
      { windowMs: 1_000 },
    );
    expect(customWindow).toHaveLength(2);

    expect(DEFAULT_MERGE_WINDOW_SECONDS).toBe(60);
    expect(
      loadConfigFromEnv({
        WX_ADAPTER_API_BASE_URL: 'http://app.local/main/api',
        WX_ADAPTER_API_KEY: 'sk-demo-not-real',
      }).mergeWindowSeconds,
    ).toBe(60);
    expect(
      loadConfigFromEnv({
        WX_ADAPTER_API_BASE_URL: 'http://app.local/main/api',
        WX_ADAPTER_API_KEY: 'sk-demo-not-real',
        WX_ADAPTER_MERGE_WINDOW_SECONDS: '30',
      }).mergeWindowMs,
    ).toBe(30_000);
  });

  it('归并后正文超过 8000 截断为 8000 并记一条日志', () => {
    const start = Date.parse('2026-12-23T02:30:00.000Z');
    const { logger, lines } = captureLogger();
    const feedbacks = mergeRawMessages(
      [
        baseRaw({
          messageTimeMs: start,
          content: '甲'.repeat(5_000),
          serverId: 'srv-1',
        }),
        baseRaw({
          messageTimeMs: start + 1_000,
          content: '乙'.repeat(5_000),
          serverId: 'srv-2',
        }),
      ],
      { windowMs: 60_000, logger },
    );
    expect(feedbacks).toHaveLength(1);
    expect(feedbacks[0].content).toHaveLength(MAX_CONTENT_LENGTH);
    expect(lines).toHaveLength(1);
    const record = JSON.parse(lines[0]) as Record<string, unknown>;
    expect(record).toMatchObject({
      event: 'content_truncated',
      toLength: MAX_CONTENT_LENGTH,
    });
  });

  it('待归并缓冲：窗口没到的组留到下一轮，窗口到了才输出', () => {
    const start = Date.parse('2026-12-23T02:30:00.000Z');
    const windowMs = 60_000;
    const first = baseRaw({ messageTimeMs: start, content: '第一条', serverId: 'srv-1' });
    const second = baseRaw({
      messageTimeMs: start + 30_000,
      content: '第二条',
      serverId: 'srv-2',
    });

    const tooEarly = takeReadyGroups([first, second], {
      windowMs,
      nowMs: start + 89_999,
    });
    expect(tooEarly.ready).toEqual([]);
    expect(tooEarly.remainingBuffer).toHaveLength(2);

    const ready = takeReadyGroups(
      [...tooEarly.remainingBuffer, baseRaw({
        messageTimeMs: start + 90_001,
        content: '第三条',
        serverId: 'srv-3',
      })],
      { windowMs, nowMs: start + 90_002 },
    );
    expect(ready.ready).toHaveLength(1);
    expect(ready.ready[0].content).toBe('第一条\n第二条');
    expect(ready.remainingBuffer.map((message: { serverId: string }) => message.serverId)).toEqual([
      'srv-3',
    ]);
  });
});

describe('R-001 S2 真实读取桩', () => {
  it('桩层明确抛 RAW_READER_NOT_IMPLEMENTED，不返回任何消息', async () => {
    const source = createLocalWeChatRawSource();
    const outcome = await Promise.allSettled([
      source.readNewMessages({ checkpoint: null }),
    ]);
    expect(outcome).toHaveLength(1);
    const settled = outcome[0];
    expect(settled.status).toBe('rejected');
    if (settled.status === 'rejected') {
      expect(settled.reason).toBeInstanceOf(AdapterError);
      expect((settled.reason as AdapterError).code).toBe(
        RAW_READER_NOT_IMPLEMENTED,
      );
      expect(settled.reason.message).toContain('真机样本');
      expect(settled.reason).not.toHaveProperty('messages');
    }
    // 不是「跳过」：再读一次仍然抛错，且没有任何可用的读结果。
    await expect(
      source.readNewMessages({ checkpoint: 'whatever' }),
    ).rejects.toMatchObject({ code: RAW_READER_NOT_IMPLEMENTED });
  });

  it('轮询周期遇到桩时原样失败，不把空数据当成功写进账本', async () => {
    const directory = makeTempDirectory();
    const ledger = new FileLedger({
      filePath: path.join(directory, 'state.json'),
    });
    await ledger.load();
    const { logger } = captureLogger();
    const client = createDeliveryClient({
      apiBaseUrl: 'http://app.local/main/api',
      apiKey: 'sk-demo-not-real',
      fetchImpl: async () => {
        throw new Error('桩测试不该发请求');
      },
    });

    await expect(
      runPollCycle({
        source: createLocalWeChatRawSource(),
        ledger,
        client,
        logger,
        nowMs: 1_700_000_000_000,
        mergeWindowMs: 60_000,
      }),
    ).rejects.toMatchObject({ code: RAW_READER_NOT_IMPLEMENTED });

    expect(ledger.state.checkpoint).toBeNull();
    expect(ledger.state.buffer).toEqual([]);
    expect(ledger.state.deliveries).toEqual([]);
  });
});

describe('R-001 S2 待发账、重试与 409', () => {
  const makeThumbnailFile = (directory: string, name = 'demo-thumb-1.jpg') => {
    const filePath = path.join(directory, name);
    writeFileSync(filePath, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
    return filePath;
  };

  const fakeSource = (batches: Array<{ messages: unknown[]; nextCheckpoint: unknown }>) => {
    const calls: unknown[] = [];
    let index = 0;
    return {
      calls,
      async readNewMessages(args: { checkpoint: unknown }) {
        calls.push(args.checkpoint);
        const batch = batches[index] ?? { messages: [], nextCheckpoint: args.checkpoint };
        index += 1;
        return batch;
      },
    };
  };

  const jsonResponse = (body: unknown, status: number) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  it('账本落盘记录读到哪，重新加载后位点仍在', async () => {
    const directory = makeTempDirectory();
    const statePath = path.join(directory, 'state.json');
    const ledger = new FileLedger({ filePath: statePath });
    await ledger.load();
    ledger.state.checkpoint = { cursor: 'demo-cursor-1' };
    ledger.state.buffer = [baseRaw()];
    await ledger.save();

    const reloaded = new FileLedger({ filePath: statePath });
    await reloaded.load();
    expect(reloaded.state.checkpoint).toEqual({ cursor: 'demo-cursor-1' });
    expect(reloaded.state.buffer).toHaveLength(1);
    expect(reloaded.state.buffer[0].serverId).toBe('srv-1');
    const raw = readFileSync(statePath, 'utf8');
    expect(JSON.parse(raw).version).toBe(1);
    expect(statSync(statePath).mode & 0o777).toBe(0o600);
  });

  it('503/5xx 与网络失败按退避重试，重发 body 与 Idempotency-Key 逐字节相同，附件不重复上传', async () => {
    const directory = makeTempDirectory();
    const thumbnail = makeThumbnailFile(directory);
    const ledger = new FileLedger({
      filePath: path.join(directory, 'state.json'),
    });
    await ledger.load();
    const { logger, lines } = captureLogger();
    const calls: Array<{ url: string; init: RequestInit }> = [];
    let intakeAttempts = 0;
    let uploadCalls = 0;
    const fetchImpl = async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith('/quality/feedback-files')) {
        uploadCalls += 1;
        return jsonResponse({ data: { attachmentId: 'att-demo-1' } }, 201);
      }
      intakeAttempts += 1;
      if (intakeAttempts === 1) {
        return jsonResponse(
          { error: { status: 'INTERNAL_ERROR', reason: 'INTERNAL_ERROR', message: '暂时失败' } },
          503,
        );
      }
      if (intakeAttempts === 2) {
        throw new Error('网络错误：不该出现在日志里的原始错误信息');
      }
      return jsonResponse({ data: { message: { id: 'msg-demo-1' } } }, 201);
    };
    const client = createDeliveryClient({
      apiBaseUrl: 'http://app.local/main/api',
      apiKey: 'sk-demo-not-real',
      fetchImpl,
    });
    const start = Date.parse('2026-12-23T02:30:00.000Z');
    const source = fakeSource([
      {
        messages: [
          baseRaw({
            messageTimeMs: start,
            content: '尺寸超差',
            thumbnailFiles: [thumbnail],
            serverId: 'srv-1',
          }),
        ],
        nextCheckpoint: 'cursor-1',
      },
    ]);

    await runPollCycle({
      source,
      ledger,
      client,
      logger,
      nowMs: start + 60_000,
      mergeWindowMs: 60_000,
      retryPolicy: { maxAttempts: 4, baseDelayMs: 100, maxDelayMs: 1_000 },
    });
    expect(ledger.state.deliveries).toHaveLength(1);
    expect(ledger.state.deliveries[0]).toMatchObject({
      externalId: 'wt:demo:grp-demo-01@chatroom:srv-1',
      attempts: 1,
      lastErrorCode: 'HTTP_503',
    });
    expect(ledger.state.deliveries[0].nextAttemptAt).toBe(start + 60_000 + 100);
    expect(ledger.state.deliveries[0].attachmentIds).toEqual(['att-demo-1']);
    expect(ledger.state.deliveries[0].body).toBeTypeOf('string');
    expect(uploadCalls).toBe(1);
    expect(intakeAttempts).toBe(1);

    const firstKey = (calls[1].init.headers as Record<string, string>)['Idempotency-Key'];
    const firstBody = calls[1].init.body as string;
    expect(firstKey).toBe(buildIdempotencyKey('wt:demo:grp-demo-01@chatroom:srv-1'));

    await runPollCycle({
      source,
      ledger,
      client,
      logger,
      nowMs: start + 60_000 + 100,
      mergeWindowMs: 60_000,
      retryPolicy: { maxAttempts: 4, baseDelayMs: 100, maxDelayMs: 1_000 },
    });
    expect(ledger.state.deliveries).toHaveLength(1);
    expect(ledger.state.deliveries[0]).toMatchObject({
      attempts: 2,
      lastErrorCode: 'NETWORK_ERROR',
    });
    expect(ledger.state.deliveries[0].nextAttemptAt).toBe(start + 60_000 + 100 + 200);

    await runPollCycle({
      source,
      ledger,
      client,
      logger,
      nowMs: start + 60_000 + 100 + 200,
      mergeWindowMs: 60_000,
      retryPolicy: { maxAttempts: 4, baseDelayMs: 100, maxDelayMs: 1_000 },
    });
    expect(ledger.state.deliveries).toEqual([]);
    expect(ledger.state.deliveredExternalIds).toContain(
      'wt:demo:grp-demo-01@chatroom:srv-1',
    );
    expect(uploadCalls).toBe(1);
    expect(intakeAttempts).toBe(3);

    const intakeCalls = calls.filter((call) =>
      call.url.endsWith('/quality/intake'),
    );
    expect(intakeCalls).toHaveLength(3);
    for (const call of intakeCalls) {
      expect((call.init.headers as Record<string, string>)['Idempotency-Key']).toBe(
        firstKey,
      );
      expect(call.init.body).toBe(firstBody);
    }
    expect(lines.map((line) => JSON.parse(line).event)).toEqual(
      expect.arrayContaining([
        'delivery_retry_scheduled',
        'delivery_accepted',
      ]),
    );
  });

  it.each(['OPERATION_CONFLICT', 'FEEDBACK_ALREADY_RECORDED'])(
    '投递返回 409 %s 当成功，库里不多一行、适配器不再重试',
    async (reason) => {
      const directory = makeTempDirectory();
      const ledger = new FileLedger({
        filePath: path.join(directory, 'state.json'),
        });
      await ledger.load();
      const { logger, lines } = captureLogger();
      let intakeCalls = 0;
      const client = createDeliveryClient({
        apiBaseUrl: 'http://app.local/main/api',
        apiKey: 'sk-demo-not-real',
        fetchImpl: async (url: string) => {
          if (url.endsWith('/quality/intake')) {
            intakeCalls += 1;
            return jsonResponse(
              { error: { status: 'ALREADY_EXISTS', reason, message: '重复投递' } },
              409,
            );
          }
          throw new Error('没有缩略图时不该上传');
        },
      });
      const start = Date.parse('2026-12-23T02:30:00.000Z');
      const source = fakeSource([
        {
          messages: [baseRaw({ messageTimeMs: start, content: '尺寸超差', serverId: 'srv-1' })],
          nextCheckpoint: 'cursor-1',
        },
      ]);

      await runPollCycle({
        source,
        ledger,
        client,
        logger,
        nowMs: start + 60_000,
        mergeWindowMs: 60_000,
      });

      expect(intakeCalls).toBe(1);
      expect(ledger.state.deliveries).toEqual([]);
      expect(ledger.state.dead).toEqual([]);
      expect(ledger.state.deliveredExternalIds).toContain(
        'wt:demo:grp-demo-01@chatroom:srv-1',
      );
      const accepted = lines
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .find((record) => record.event === 'delivery_accepted');
      expect(accepted).toMatchObject({ outcome: 'conflict_accepted', reason });
    },
  );

  it('其它 409 与 4xx 不静默当成功；重试超过上限记为失败', async () => {
    const directory = makeTempDirectory();
    const ledger = new FileLedger({
      filePath: path.join(directory, 'state.json'),
    });
    await ledger.load();
    const { logger, lines } = captureLogger();
    let intakeCalls = 0;
    const client = createDeliveryClient({
      apiBaseUrl: 'http://app.local/main/api',
      apiKey: 'sk-demo-not-real',
      fetchImpl: async () => {
        intakeCalls += 1;
        return jsonResponse(
          { error: { status: 'INVALID_ARGUMENT', reason: 'INVALID_INPUT', message: '坏请求' } },
          400,
        );
      },
    });
    const start = Date.parse('2026-12-23T02:30:00.000Z');
    const source = fakeSource([
      {
        messages: [baseRaw({ messageTimeMs: start, content: '尺寸超差', serverId: 'srv-1' })],
        nextCheckpoint: 'cursor-1',
      },
    ]);
    await runPollCycle({
      source,
      ledger,
      client,
      logger,
      nowMs: start + 60_000,
      mergeWindowMs: 60_000,
    });
    expect(intakeCalls).toBe(1);
    expect(ledger.state.deliveries).toEqual([]);
    expect(ledger.state.dead).toHaveLength(1);
    expect(ledger.state.dead[0]).toMatchObject({ errorCode: 'HTTP_400' });
    expect(lines.map((line) => JSON.parse(line).event)).toContain('delivery_failed');
  });

  it('重试间隔按配置指数增长并封顶', () => {
    const policy = { baseDelayMs: 100, maxDelayMs: 1_000 };
    expect(retryDelayMs(1, policy)).toBe(100);
    expect(retryDelayMs(2, policy)).toBe(200);
    expect(retryDelayMs(3, policy)).toBe(400);
    expect(retryDelayMs(4, policy)).toBe(800);
    expect(retryDelayMs(5, policy)).toBe(1_000);
    expect(retryDelayMs(50, policy)).toBe(1_000);
  });
});

describe('R-001 S2 日志禁记项反向断言', () => {
  it('日志器只输出白名单字段，正文、昵称、微信号、群内标识、附件、密钥与令牌都被丢掉', () => {
    const { logger, lines } = captureLogger();
    const secrets = [
      '正文秘密-甲',
      '昵称秘密-甲',
      '微信号秘密-甲',
      '群内标识秘密-甲',
      '/tmp/秘密缩略图.jpg',
      '附件内容秘密-甲',
      'sk-日志秘密-甲',
      '回调令牌秘密-甲',
      '原始错误信息秘密-甲',
    ];
    logger.event('sensitive_probe', {
      content: secrets[0],
      senderNickname: secrets[1],
      senderName: secrets[1],
      senderContact: secrets[2],
      senderWechatId: secrets[2],
      senderWxid: secrets[2],
      senderAlias: secrets[2],
      senderGroupId: secrets[3],
      thumbnailFiles: [secrets[4]],
      attachmentContent: secrets[5],
      apiKey: secrets[6],
      token: secrets[7],
      errorMessage: secrets[8],
      count: 1,
    });
    expect(lines).toHaveLength(1);
    const record = JSON.parse(lines[0]) as Record<string, unknown>;
    expect(record).toEqual({
      at: '1970-01-01T00:00:00.000Z',
      event: 'sensitive_probe',
      count: 1,
    });
    for (const secret of secrets) {
      expect(lines[0]).not.toContain(secret);
    }
  });

  it('整条投递链路记日志时也搜不到正文、昵称、微信号、附件路径与 API 密钥', async () => {
    const directory = makeTempDirectory();
    const thumbnail = path.join(directory, '秘密缩略图-甲.jpg');
    writeFileSync(thumbnail, new Uint8Array([0xff, 0xd8, 0xff, 0xe0]));
    const ledger = new FileLedger({
      filePath: path.join(directory, 'state.json'),
    });
    await ledger.load();
    const { logger, lines } = captureLogger();
    const apiKey = 'sk-日志秘密-乙';
    const content = '正文秘密-乙';
    const nickname = '昵称秘密-乙';
    const wechatId = '微信号秘密-乙';
    const fetchImpl = async (url: string) => {
      if (url.endsWith('/quality/feedback-files')) {
        return new Response(
          JSON.stringify({ data: { attachmentId: 'att-demo-1' } }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        );
      }
      throw new Error(`请求失败 ${apiKey} ${content} ${nickname} ${wechatId}`);
    };
    const client = createDeliveryClient({
      apiBaseUrl: 'http://app.local/main/api',
      apiKey,
      fetchImpl,
    });
    const start = Date.parse('2026-12-23T02:30:00.000Z');
    const source = fakeSourceForLogging(start, thumbnail, content, nickname, wechatId);
    await runPollCycle({
      source,
      ledger,
      client,
      logger,
      nowMs: start + 60_000,
      mergeWindowMs: 60_000,
    });

    expect(lines.length).toBeGreaterThan(0);
    const joined = lines.join('\n');
    for (const secret of [content, nickname, wechatId, thumbnail, apiKey]) {
      expect(joined).not.toContain(secret);
    }
    // 期望事件仍在，证明这条反向断言不是把日志整个关掉换来的。
    expect(lines.map((line) => JSON.parse(line).event)).toEqual(
      expect.arrayContaining(['delivery_retry_scheduled']),
    );
  });

  it('错误码只取安全形状，不把错误 message 写进日志字段', () => {
    const { logger, lines } = captureLogger();
    logger.event('probe', {
      errorCode: safeErrorCode(new Error('secret-message')),
      status: 503,
      reason: 'not a code; secret',
    });
    const record = JSON.parse(lines[0]) as Record<string, unknown>;
    expect(record.errorCode).toBe('UNKNOWN_ERROR');
    expect(record.reason).toBeUndefined();
    expect(lines[0]).not.toContain('secret');
  });
});

function fakeSourceForLogging(
  start: number,
  thumbnail: string,
  content: string,
  nickname: string,
  wechatId: string,
) {
  let served = false;
  return {
    async readNewMessages() {
      if (served) return { messages: [], nextCheckpoint: 'cursor-1' };
      served = true;
      return {
        messages: [
          baseRaw({
            messageTimeMs: start,
            content,
            senderNickname: nickname,
            senderAlias: wechatId,
            senderWxid: 'wxid-secret-乙',
            thumbnailFiles: [thumbnail],
            serverId: 'srv-1',
          }),
        ],
        nextCheckpoint: 'cursor-1',
      };
    },
  };
}
