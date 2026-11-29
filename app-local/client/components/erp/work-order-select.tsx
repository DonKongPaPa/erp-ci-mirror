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

export function WorkOrderSelect({
  error: validationError,
  ...props
}: WorkOrderSelectProps) {
  const { items, error, loading, reload } = useOptionPage<WorkOrderRow>(
    'work-orders',
    true,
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
