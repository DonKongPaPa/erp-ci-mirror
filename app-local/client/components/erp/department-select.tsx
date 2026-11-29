/**
 * 部门搜索下拉（批 0 地基）。用 `useDepartmentOptions` 读收窄的
 * `GET /department-options`（只回 id 与 name），打字按名称过滤，回传部门标识。
 *
 * 用法：
 *   <DepartmentSelect value={departmentId} onChange={setDepartmentId}
 *     labels={{ ariaLabel, placeholder, searchLabel, emptyLabel,
 *               loadingLabel, errorLabel, retryLabel, clearLabel }}
 *     error={errors.departmentId} />
 * `labels` 由调用页从自己的 locale 里取；清空回传空串。
 */
import { useMemo } from 'react';

import { departmentChoices, useDepartmentOptions } from './options.js';
import {
  SearchSelect,
  type ArchiveSelectProps,
  type SearchChoice,
} from './search-select.js';

export type DepartmentSelectProps = ArchiveSelectProps;

export function DepartmentSelect({
  error: validationError,
  ...props
}: DepartmentSelectProps) {
  const { items, error, loading, reload } = useDepartmentOptions(true);
  const choices = useMemo<SearchChoice[]>(
    () =>
      departmentChoices(items).map((choice) => ({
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
