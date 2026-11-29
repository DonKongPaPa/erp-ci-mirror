import { ApiClientError } from '@nocobase/app-client';

import { errorText } from '#components/erp/messages';

/**
 * 服务端 `server/routes/material-shortages.ts` 里 REASON 表的逐条映射。
 * 键是 error.reason（内部规则码），值是 `materialShortages.rules.*` 的文案键；
 * 内部码只用于分支，不端给用户。服务端改码时这里要同步。
 */
export const SHORTAGE_RULES = {
  SHORTAGE_INVALID_INPUT: 'invalidInput',
  SHORTAGE_NOT_FOUND: 'notFound',
  SHORTAGE_NOT_DRAFT: 'notDraft',
  SHORTAGE_CONVERTED: 'converted',
  SHORTAGE_TOO_MANY_PRODUCTS: 'tooManyProducts',
  SHORTAGE_BOM_NOT_EFFECTIVE: 'bomNotEffective',
  BOM_CYCLE: 'bomCycle',
  SHORTAGE_NO_SELECTED: 'noSelected',
  SHORTAGE_DEPARTMENT_INVALID: 'departmentInvalid',
  SHORTAGE_PRODUCT_INVALID: 'productInvalid',
  SHORTAGE_CONVERT_FAILED: 'convertFailed',
} as const;

export type ShortageRuleReason = keyof typeof SHORTAGE_RULES;

type Translate = (
  key: string,
  options?: Record<string, unknown>,
) => string;

/** 已知规则码翻成中文；未知错误退回通用提示，绝不把内部码直接显示出来。 */
export function ruleText(error: unknown, t: Translate): string {
  const reason =
    error instanceof ApiClientError ? error.reason : undefined;
  const key =
    reason === undefined
      ? undefined
      : SHORTAGE_RULES[reason as ShortageRuleReason];
  return key === undefined
    ? errorText(error, t)
    : t(`materialShortages.rules.${key}`);
}
