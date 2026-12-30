/**
 * 往来单位搜索下拉（批 0 地基）。显示「编码 名称」，按编码与名称打字过滤，回传往来单位标识。
 * 数据源：`useOptionPage` 读窄端点 `GET /customers/options` 或 `GET /suppliers/options`
 * （只回 id/code/name，不回联系人、电话、地址；`q` 支持编码与名称）。
 * `kind` 由调用页按单据侧给定；没有类型的筛选两侧都读后合并。打字过滤仍在控件的
 * Combobox 里做，不从列表端点取整行。
 */
import { useMemo } from 'react';

import { ArchivePickerFilter } from './filter-panel.js';
import { useOptionPage } from './options.js';
import {
  SearchSelect,
  type ArchiveSelectProps,
  type SearchChoice,
} from './search-select.js';

interface PartnerRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface PartnerSearchSelectProps extends ArchiveSelectProps {
  /** 只查客户或只查供应商；不传则两侧都列（报表里没有类型的往来单位筛选项）。 */
  readonly kind?: 'customer' | 'supplier';
}

function usePartnerChoices(
  kind: 'customer' | 'supplier' | undefined,
  enabled: boolean,
) {
  const customers = useOptionPage<PartnerRow>(
    'customers/options',
    enabled && kind !== 'supplier',
  );
  const suppliers = useOptionPage<PartnerRow>(
    'suppliers/options',
    enabled && kind !== 'customer',
  );
  const items = useMemo<PartnerRow[]>(() => {
    if (kind === 'customer') return [...(customers.items ?? [])];
    if (kind === 'supplier') return [...(suppliers.items ?? [])];
    const seen = new Set<string>();
    return [...(customers.items ?? []), ...(suppliers.items ?? [])].filter(
      (row) => {
        if (seen.has(row.id)) return false;
        seen.add(row.id);
        return true;
      },
    );
  }, [kind, customers.items, suppliers.items]);
  const empty = items.length === 0;
  const error =
    kind === 'customer'
      ? customers.error
      : kind === 'supplier'
        ? suppliers.error
        : empty
          ? (customers.error ?? suppliers.error)
          : undefined;
  const loading =
    kind === 'customer'
      ? customers.loading
      : kind === 'supplier'
        ? suppliers.loading
        : customers.loading || suppliers.loading;
  const reload = () => {
    customers.reload();
    suppliers.reload();
  };
  const choices = useMemo<SearchChoice[]>(
    () =>
      items.map((row) => {
        const label = `${row.code} ${row.name}`.trim();
        return { value: row.id, label, search: label };
      }),
    [items],
  );
  return { choices, loading, error, reload };
}

export function PartnerSearchSelect({
  kind,
  error: validationError,
  ...props
}: PartnerSearchSelectProps) {
  const { choices, loading, error, reload } = usePartnerChoices(kind, true);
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

/** 筛选面板里的往来单位多选：选项来自同一份窄端点，控件是 ArchivePicker。 */
export function PartnerPickerFilter({
  id = 'partner-picker',
  label,
  values,
  unit,
  onChange,
  kind,
  enabled = true,
}: {
  readonly id?: string;
  readonly label: string;
  readonly values: readonly string[];
  readonly unit: string;
  readonly onChange: (values: readonly string[]) => void;
  readonly kind?: 'customer' | 'supplier';
  readonly enabled?: boolean;
}) {
  const { choices } = usePartnerChoices(kind, enabled);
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
