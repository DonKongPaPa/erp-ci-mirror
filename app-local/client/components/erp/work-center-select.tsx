/**
 * 工作中心搜索下拉（与批 0 五个档案下拉同构）。显示「编码 名称」，按编码与名称打字过滤，
 * 回传工作中心标识。数据源：`useOptionPage` 读 `GET /work-centers?active=active`（只取在用），
 * 该端点是 MES 设置的现成列表端点，不另开服务端选项端点。
 *
 * 用法：
 *   <WorkCenterSelect value={workCenterId} onChange={setWorkCenterId}
 *     labels={{ ariaLabel, placeholder, searchLabel, emptyLabel,
 *               loadingLabel, errorLabel, retryLabel, clearLabel }}
 *     error={errors.defaultWorkCenterId} />
 * `labels` 由调用页从自己的 locale 里取；清空回传空串。
 */
import { useMemo } from 'react';

import { useOptionPage } from './options.js';
import {
  SearchSelect,
  type ArchiveSelectProps,
  type SearchChoice,
} from './search-select.js';

interface WorkCenterRow {
  readonly id: string;
  readonly code?: string;
  readonly name: string;
}

export type WorkCenterSelectProps = ArchiveSelectProps;

export function WorkCenterSelect({
  error: validationError,
  ...props
}: WorkCenterSelectProps) {
  const { items, error, loading, reload } = useOptionPage<WorkCenterRow>(
    'work-centers?active=active',
    true,
  );
  const choices = useMemo<SearchChoice[]>(
    () =>
      (items ?? []).map((row) => {
        const label = `${row.code ?? ''} ${row.name}`.trim();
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
