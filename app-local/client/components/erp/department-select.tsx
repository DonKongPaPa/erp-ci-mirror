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

import { ArchivePickerFilter } from './filter-panel.js';
import { departmentChoices, useDepartmentOptions } from './options.js';
import {
  SearchSelect,
  type ArchiveSelectProps,
  type SearchChoice,
} from './search-select.js';

export type DepartmentSelectProps = ArchiveSelectProps;

function useDepartmentChoices(enabled: boolean) {
  const { items, error, loading, reload } = useDepartmentOptions(enabled);
  const choices = useMemo<SearchChoice[]>(
    () =>
      departmentChoices(items).map((choice) => ({
        value: choice.value,
        label: choice.label,
        search: choice.label,
      })),
    [items],
  );
  return { choices, error, loading, reload };
}

export function DepartmentSelect({
  error: validationError,
  ...props
}: DepartmentSelectProps) {
  const { choices, error, loading, reload } = useDepartmentChoices(true);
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

/** 筛选面板里的部门多选：选项来自同一份窄端点，控件是 ArchivePicker。 */
export function DepartmentPickerFilter({
  id = 'department-picker',
  label,
  values,
  unit,
  onChange,
  enabled = true,
}: {
  readonly id?: string;
  readonly label: string;
  readonly values: readonly string[];
  readonly unit: string;
  readonly onChange: (values: readonly string[]) => void;
  readonly enabled?: boolean;
}) {
  const { choices } = useDepartmentChoices(enabled);
  return (
    <ArchivePickerFilter
      id={id}
      label={label}
      values={values}
      choices={choices}
      unit={unit}
      onChange={onChange}
    />
  );
}
