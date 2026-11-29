import { ApiClientError } from '@nocobase/app-client';
import { errorText, type Translate } from '#components/erp/messages';

import { WORK_REPORT_RULE_REASONS } from './page-id.js';

const KNOWN: ReadonlySet<string> = new Set(WORK_REPORT_RULE_REASONS);

/**
 * 报工规则码逐条映射中文。服务端已带本地化消息时也可能只是英文原话，
 * 因此这里按 reason 优先取自己的词条；未知 reason 回落通用错误提示。
 */
export function workReportErrorText(error: unknown, t: Translate): string {
  if (
    error instanceof ApiClientError &&
    error.reason !== undefined &&
    KNOWN.has(error.reason)
  )
    return t('workReports.errors.' + error.reason);
  return errorText(error, t);
}
