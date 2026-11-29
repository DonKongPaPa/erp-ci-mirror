/**
 * R-094 第一片：委外领域的规则码与错误。单独成文件，供业务服务与过账回写共用，
 * 避免 `inventory → outsourcing-progress → outsourcing → inventory` 的模块环。
 */
export type OutsourceRuleCode =
  | 'not-found'
  | 'state-invalid'
  | 'issue-exceed'
  | 'receipt-exceed'
  | 'qty-invalid'
  | 'warehouse-invalid'
  | 'partner-invalid'
  | 'already-received'
  | 'not-draft'
  | 'fee-forbidden';

export class OutsourceRuleError extends Error {
  public constructor(
    readonly code: OutsourceRuleCode,
    readonly detail?: string,
  ) {
    super(detail ?? `Outsourcing rule violated: ${code}`);
    this.name = 'OutsourceRuleError';
  }
}

export function fail(code: OutsourceRuleCode, detail?: string): never {
  throw new OutsourceRuleError(code, detail);
}
