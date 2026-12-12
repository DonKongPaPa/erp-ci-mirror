/**
 * 人员搜索下拉（批 0 地基）。只列标识与姓名，用 `usePersonOptions` 读收窄的
 * `GET /person-options`（只回 userId、name、部门摘要；不回邮箱、手机号、工号），
 * 打字按姓名过滤，回传 userId。
 *
 * 用法：
 *   <PersonSelect value={userId} onChange={setUserId}
 *     labels={{ ariaLabel, placeholder, searchLabel, emptyLabel,
 *               loadingLabel, errorLabel, retryLabel, clearLabel }}
 *     error={errors.userId} />
 * `labels` 由调用页从自己的 locale 里取；清空回传空串。`enabled` 为假时不取选项，
 * 由调用方决定何时才需要这份名单。
 */
import { useMemo } from 'react';

import { personChoices, usePersonOptions } from './options.js';
import {
  SearchSelect,
  type ArchiveSelectProps,
  type SearchChoice,
} from './search-select.js';

export interface PersonSelectProps extends ArchiveSelectProps {
  /** 默认取数；页面确认不需要人员名单时传 false，一次请求都不发。 */
  readonly enabled?: boolean;
}

export function PersonSelect({
  error: validationError,
  enabled = true,
  ...props
}: PersonSelectProps) {
  const { items, error, loading, reload } = usePersonOptions(enabled);
  const choices = useMemo<SearchChoice[]>(
    () =>
      personChoices(items).map((choice) => ({
        value: choice.value,
        label: choice.label,
        search: choice.label,
      })),
    [items],
  );
  return (
    <SearchSelect
      {...props}
      validationError={validationError}
      choices={choices}
      loading={loading}
      loadError={error}
      onRetry={reload}
    />
  );
}
