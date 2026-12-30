import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { AdapterError } from './errors.mjs';

const LEDGER_VERSION = 1;

function initialState() {
  return {
    version: LEDGER_VERSION,
    checkpoint: null,
    buffer: [],
    deliveries: [],
    deliveredExternalIds: [],
    dead: [],
  };
}

/**
 * 适配器的本地待发账：记已读到的位点、待归并的原始消息、待投递/重试的条目、
 * 最近已成功投递的 externalId（防止读取层重叠时重复上传）与永久失败的记录。
 *
 * 文件名与位置由部署环境指定；写入用临时文件 + rename，权限 0600。
 * 账本里保存请求体是为了重发逐字节相同；它留在适配器机器上，不进日志、不入库。
 */
export class FileLedger {
  /**
   * @param {{ filePath: string, maxDeliveredIds?: number }} options
   */
  constructor({ filePath, maxDeliveredIds = 500 }) {
    this.filePath = filePath;
    this.maxDeliveredIds = maxDeliveredIds;
    this._state = initialState();
  }

  get state() {
    return this._state;
  }

  async load() {
    let raw;
    try {
      raw = await readFile(this.filePath, 'utf8');
    } catch (error) {
      if (/** @type {{ code?: string }} */ (error)?.code === 'ENOENT') {
        this._state = initialState();
        return;
      }
      throw new AdapterError('INVALID_LEDGER', '待发账文件无法读取');
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new AdapterError('INVALID_LEDGER', '待发账文件不是合法 JSON');
    }
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      parsed.version !== LEDGER_VERSION
    ) {
      throw new AdapterError('INVALID_LEDGER', '待发账文件版本不受支持');
    }
    this._state = {
      version: LEDGER_VERSION,
      checkpoint: parsed.checkpoint ?? null,
      buffer: Array.isArray(parsed.buffer) ? parsed.buffer : [],
      deliveries: Array.isArray(parsed.deliveries) ? parsed.deliveries : [],
      deliveredExternalIds: Array.isArray(parsed.deliveredExternalIds)
        ? parsed.deliveredExternalIds
        : [],
      dead: Array.isArray(parsed.dead) ? parsed.dead : [],
    };
  }

  async save() {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const temporary = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(this._state, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await rename(temporary, this.filePath);
  }
}
