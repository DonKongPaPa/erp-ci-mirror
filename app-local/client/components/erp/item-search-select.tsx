/**
 * 物料搜索下拉（批 0 地基）。显示「编码 名称 单位」，按编码、名称、规格打字过滤，回传物料标识。
 * 数据源：`useOptionPage` 读窄端点 `GET /items/options?page&pageSize`（只回 id/code/name/spec/unit，
 * 不回价格等列；`q` 支持编码与名称）。单位名由服务端解析后直接给出，不再另读 `/units`。
 * 打字过滤仍在控件的 Combobox 里做，规格也进搜索词。
 *
 * 用法：
 *   <ItemSearchSelect value={itemId} onChange={setItemId}
 *     labels={{ ariaLabel, placeholder, searchLabel, emptyLabel,
 *               loadingLabel, errorLabel, retryLabel, clearLabel }}
 *     error={errors.itemId} />
 * `labels` 由调用页从自己的 locale 里取；清空回传空串。
 */
import { useMemo } from 'react';

import { ArchivePickerFilter } from './filter-panel.js';
import { useOptionPage } from './options.js';
import {
  SearchSelect,
  type ArchiveSelectProps,
  type SearchChoice,
} from './search-select.js';

interface ItemRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unit: string;
}

export type ItemSearchSelectProps = ArchiveSelectProps;

function useItemChoices(enabled: boolean) {
  const { items, error, loading, reload } = useOptionPage<ItemRow>(
    'items/options',
    enabled,
  );
  const choices = useMemo<SearchChoice[]>(
    () =>
      (items ?? []).map((row) => {
        const label =
          `${row.code} ${row.name}${row.unit ? ` ${row.unit}` : ''}`.trim();
        return {
          value: row.id,
          label,
          search: `${row.code} ${row.name} ${row.spec ?? ''} ${row.unit}`,
        };
      }),
    [items],
  );
  return { choices, error, loading, reload };
}

export function ItemSearchSelect({
  error: validationError,
  ...props
}: ItemSearchSelectProps) {
  const { choices, error, loading, reload } = useItemChoices(true);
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

/** 筛选面板里的物料多选：选项来自同一份窄端点，控件是 ArchivePicker。 */
export function ItemPickerFilter({
  id = 'item-picker',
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
  const { choices } = useItemChoices(enabled);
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
