/**
 * 工单搜索下拉（批 0 地基，给单台码页筛选用）。显示「工单号 产品名」，按工单号、
 * 产品名与产品编码打字过滤，回传工单标识。
 * 数据源：`useOptionPage` 读 `GET /work-orders?page&pageSize`（该端点不带价格列，
 * 但没有 `q` 搜索参数，所以过滤在控件内做）。另有一个窄端点
 * `/work-orders/receivable-options` 支持按工单号搜，可它只服务收货场景（要 receiptView、
 * 按可收数量过滤，且不回工单 id），不能当通用选择器。服务端缺口见合并请求正文。
 *
 * 用法：
 *   <WorkOrderSelect value={workOrderId} onChange={setWorkOrderId}
 *     labels={{ ariaLabel, placeholder, searchLabel, emptyLabel,
 *               loadingLabel, errorLabel, retryLabel, clearLabel }}
 *     error={errors.workOrderId} />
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

interface WorkOrderRow {
  readonly id: string;
  readonly docNo: string;
  readonly product?: { readonly code?: string; readonly name?: string } | null;
}

export type WorkOrderSelectProps = ArchiveSelectProps;

function useWorkOrderChoices(enabled: boolean) {
  const { items, error, loading, reload } = useOptionPage<WorkOrderRow>(
    'work-orders',
    enabled,
  );
  const choices = useMemo<SearchChoice[]>(
    () =>
      (items ?? []).map((row) => {
        const name = row.product?.name ?? '';
        const label = `${row.docNo}${name ? ` ${name}` : ''}`;
        return {
          value: row.id,
          label,
          search: `${row.docNo} ${name} ${row.product?.code ?? ''}`,
        };
      }),
    [items],
  );
  return { choices, error, loading, reload };
}

export function WorkOrderSelect({
  error: validationError,
  ...props
}: WorkOrderSelectProps) {
  const { choices, error, loading, reload } = useWorkOrderChoices(true);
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

/** 筛选面板里的工单多选：选项来自同一份窄端点，控件是 ArchivePicker。 */
export function WorkOrderPickerFilter({
  id = 'work-order-picker',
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
  const { choices } = useWorkOrderChoices(enabled);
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
