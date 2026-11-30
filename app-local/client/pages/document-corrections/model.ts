import type { CorrectionTab } from '#components/erp/correction-shared';

/** 只用到 t(key, options) 这一形，避免把框架类型绑进这个小模块。 */
type Translator = (key: string, options?: Record<string, unknown>) => string;

/**
 * 两个页签各取各的数据：待我审批只取 `requested`（要 review），
 * 我提交的取本人全部（view 的记录范围由端点算）。
 */
export const CORRECTION_SCOPES: readonly CorrectionTab[] = [
  'pending',
  'submitted',
];

export function statusLabel(t: Translator, status: string): string {
  return t(`documentCorrections.status.${status}`, { defaultValue: status });
}
