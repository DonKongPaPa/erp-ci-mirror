/**
 * 往来单位搜索下拉（批 0 地基）。显示「编码 名称」，按编码与名称打字过滤，回传往来单位标识。
 * 数据源：`useOptionPage` 读窄端点 `GET /partners/options?page&pageSize`（只回 id/code/name，
 * 不回联系人、电话、地址；`kind` 走服务端的客户/供应商过滤，`q` 支持编码与名称）。
 * 打字过滤仍在控件的 Combobox 里做，不从列表端点取整行。
 *
 * 用法：
 *   <PartnerSearchSelect value={partnerId} onChange={setPartnerId}
 *     labels={{ ariaLabel, placeholder, searchLabel, emptyLabel,
 *               loadingLabel, errorLabel, retryLabel, clearLabel }}
 *     kind='supplier' error={errors.partnerId} />
 * `labels` 由调用页从自己的 locale 里取；清空回传空串。
 */
import { useMemo } from 'react';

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
  /** 只查客户或只查供应商；不传则两类都列。 */
  readonly kind?: 'customer' | 'supplier';
}

export function PartnerSearchSelect({
  kind,
  error: validationError,
  ...props
}: PartnerSearchSelectProps) {
  const path =
    kind === undefined
      ? 'partners/options'
      : `partners/options?kind=${kind}`;
  const { items, error, loading, reload } = useOptionPage<PartnerRow>(path, true);
  const choices = useMemo<SearchChoice[]>(
    () =>
      (items ?? []).map((row) => {
        const label = `${row.code} ${row.name}`.trim();
        return { value: row.id, label, search: label };
      }),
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
