/**
 * 明细行规则错误的位置信息：规则码不变，只在错误体里追加 { line, field }，
 * 让前端把红字落到具体那一行那一格。行号从 1 数，与页面上的序号一致。
 *
 * 复用框架 ApiError.fieldViolations 的通道：沿用它的 { field, description, reason }，
 * 额外带一个 line。没有位置信息的旧码不带这个键，前端照旧标在「明细」节上。
 */
export interface LineViolation {
  readonly line: number;
  readonly field: string;
}

export interface LineFieldViolation {
  readonly line: number;
  readonly field: string;
  readonly description: string;
  readonly reason: string;
}

export function toLineFieldViolations(
  violations: readonly LineViolation[] | undefined,
  description: string,
  reason: string,
): readonly LineFieldViolation[] | undefined {
  if (violations === undefined || violations.length === 0) return undefined;
  return violations.map((violation) => ({
    line: violation.line,
    field: violation.field,
    description,
    reason,
  }));
}
