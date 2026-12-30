import { AdapterError } from './errors.mjs';

export const RAW_READER_NOT_IMPLEMENTED = 'RAW_READER_NOT_IMPLEMENTED';

/**
 * 真实读取层留桩。按设计（R-001 「本地轮询读群」）适配器最终要读本地微信库，
 * 但本机没有微信客户端、登录态与真机样本，以下口径都还没有核实：
 * - 实际数据根路径（`~/Documents/xwechat_files` 与 `~/xwechat_files` 两说未定）
 * - SQLCipher 库密钥提取（4.1.13 WCDB 混淆可能提不到）
 * - 消息正文 / 时间 / 发送者 / 服务端 id 的精确表列名
 * - `群内标识`、`读群号` 对应微信哪个字段
 * - `serverId` 缺失时的回退规则、无缩略图时的处理、消息到缩略图文件的关联规则
 *
 * 将来拿到真机样本时只补这一层：让 `createLocalWeChatRawSource()` 返回
 * `readNewMessages({ checkpoint }) -> { messages: RawMessage[], nextCheckpoint }`，
 * 每条 RawMessage 的字段形状见 `docs` 类型注释；纯逻辑、账本与投递不用改。
 */

/**
 * @typedef {Object} RawMessage
 * @property {string} groupExternalId 群 id，原样保留（含 @chatroom）
 * @property {string} readGroupNo 读群号（来源由真实读取层决定）
 * @property {string} serverId 微信服务端消息 id（缺失回退由真实读取层决定）
 * @property {string} senderNickname 发件人昵称
 * @property {string} senderGroupId 群内标识（来源由真实读取层决定）
 * @property {string | null | undefined} senderAlias 微信号 alias
 * @property {string | null | undefined} senderWxid 微信号 wxid
 * @property {string} content 消息文字正文
 * @property {number} messageTimeMs 消息时间（Unix 毫秒）
 * @property {string[]} thumbnailFiles 明文缩略图文件路径（jpeg/png/webp）
 */

/**
 * @typedef {Object} RawMessageSource
 * @property {(args: { checkpoint: unknown }) => Promise<{ messages: RawMessage[], nextCheckpoint: unknown }>} readNewMessages
 */

export class RawReaderNotImplementedError extends AdapterError {
  constructor() {
    super(
      RAW_READER_NOT_IMPLEMENTED,
      '真实读取层未接入：需要真机样本（数据根路径、消息库列名、密钥提取、群内标识/读群号字段、serverId 缺失回退、无缩略图处理、缩略图关联均待定）',
    );
    this.name = 'RawReaderNotImplementedError';
  }
}

/**
 * 本地微信库读取的桩：每次调用都明确抛错，绝不返回假数据或空结果冒充成功。
 *
 * @returns {RawMessageSource}
 */
export function createLocalWeChatRawSource() {
  return Object.freeze({
    async readNewMessages() {
      throw new RawReaderNotImplementedError();
    },
  });
}
