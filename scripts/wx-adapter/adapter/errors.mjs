/**
 * 适配器内部错误：只带稳定的错误码，不把原始消息或凭据放进 message。
 * 日志与待发账只记 code，不记敏感值。
 */
export class AdapterError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'AdapterError';
    this.code = code;
  }
}
