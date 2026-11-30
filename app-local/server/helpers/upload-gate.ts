/**
 * R-008 S2b：进程内的上传并发名额。
 *
 * 放在路由共用的一层，而不是某个端点里：反馈附件与单据附件共用同一个上限口径，
 * 名额在授权之后、读请求体之前占，整个下游链（含 bodyLimit 与 handler）在 finally 里释放。
 * 上限从 feedbackFiles 配置传入，不写死；`active` 供测试在收尾时核对没有漏放。
 */
class UploadGate {
  private count = 0;

  public get active(): number {
    return this.count;
  }

  public acquire(limit: number): boolean {
    if (this.count >= limit) return false;
    this.count += 1;
    return true;
  }

  public release(): void {
    this.count = Math.max(0, this.count - 1);
  }
}

export const uploadGate = new UploadGate();
