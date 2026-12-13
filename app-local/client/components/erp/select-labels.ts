/**
 * 五个档案下拉共用的文案装配：通用词条取 `erp.archiveSelect.*`，
 * 无障碍名称由调用页按字段给（`ariaLabel`）。控件本身不接 `t()`。
 */
import type { Translate } from './messages.js';
import type { SearchSelectLabels } from './search-select.js';

export function personSelectLabels(
  t: Translate,
  ariaLabel: string,
): SearchSelectLabels {
  return {
    ...archiveSelectLabels(t, ariaLabel),
    searchPrompt: t('erp.personSelect.searchPrompt'),
  };
}

export function archiveSelectLabels(
  t: Translate,
  ariaLabel: string,
): SearchSelectLabels {
  return {
    ariaLabel,
    placeholder: t('erp.archiveSelect.placeholder'),
    searchLabel: t('erp.archiveSelect.search'),
    emptyLabel: t('erp.archiveSelect.empty'),
    loadingLabel: t('erp.archiveSelect.loading'),
    errorLabel: t('erp.archiveSelect.error'),
    retryLabel: t('erp.archiveSelect.retry'),
    clearLabel: t('erp.archiveSelect.clear'),
  };
}
