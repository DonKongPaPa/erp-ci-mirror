import { unitName, useItemDictionaries } from '../items/dictionaries.js';
import { resolveListState, useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { useSearchParams } from 'react-router';

import { DataTable } from '#components/data-table';
import {
  ActiveFilterChips,
  FilterRow,
  ListPage,
  SelectFilter,
  type FilterChip,
} from '#components/erp/list-page';
import { useOptionPage } from '#components/erp/options';
import { StatusBadge } from '#components/status-badge';
import { Card, CardContent, CardHeader, CardTitle } from '#components/ui/card';
import { Input } from '#components/ui/input';

import {
  qtyText,
  searchOf,
  WORK_ORDER_STATUSES,
  percentText,
  type BoardList,
  type BoardRow,
  type BoardTotals,
  type WorkOrderStatus,
} from './model.js';

const DASHBOARD = {
  resource: { type: 'composite', id: 'productionDashboards' },
  action: 'view',
} as const;

/** 取数前的零占位；拿到结果后一律用服务端的全量 totals。 */
const EMPTY_TOTALS: BoardTotals = {
  planQty: 0, goodQty: 0, badQty: 0, orders: 0,
};

const toneOf = (status: string): 'info' | 'warning' | 'success' | 'neutral' => {
  if (status === 'issued') return 'info';
  if (status === 'online') return 'warning';
  if (status === 'completed') return 'success';
  return 'neutral';
};

function pageOf(value: string | null, fallback: number): number {
  if (value === null) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 100
    ? parsed
    : fallback;
}

interface WorkCenterOption {
  readonly id: string;
  readonly code?: string;
  readonly name: string;
}

interface SalesOrderOption {
  readonly id: string;
  readonly orderNo?: string;
}

function FilterInput({
  label,
  value,
  onChange,
  testId,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly testId: string;
}): ReactElement {
  return (
    <label className='flex w-48 flex-col gap-1.5'>
      <span className='text-sm font-medium'>{label}</span>
      <Input
        data-testid={testId}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </label>
  );
}

/** R-091 工单进度板：两个只读端点之一，筛选与分页都在 URL 里，刷新可恢复。 */
export default function ProductionBoardPage(): ReactElement {
  const { t } = useTranslation();
  const dictionaries = useItemDictionaries(true);
  const { locale } = useLocale();
  const api = useApiClient();
  const view = useCan(DASHBOARD);
  const [searchParams, setSearchParams] = useSearchParams();
  // 两个下拉读现有窄清单端点（MES 工作中心、销售订单列表），不新增端点；无看板权限时不拉选项。
  const workCenters = useOptionPage<WorkCenterOption>('work-centers', view.can);
  const salesOrders = useOptionPage<SalesOrderOption>('sales-orders', view.can);

  const status = searchParams.get('status') ?? '';
  const workCenterId = searchParams.get('workCenterId') ?? '';
  const salesOrderId = searchParams.get('salesOrderId') ?? '';
  const from = searchParams.get('from') ?? '';
  const to = searchParams.get('to') ?? '';
  const page = pageOf(searchParams.get('page'), 1);
  const pageSize = pageOf(searchParams.get('pageSize'), 20);
  const workCenterOptions = useMemo(
    () =>
      (workCenters.items ?? []).map((one) => ({
        value: one.id,
        label: one.code ? `${one.code} ${one.name}` : one.name,
      })),
    [workCenters.items],
  );
  const salesOrderOptions = useMemo(
    () =>
      (salesOrders.items ?? []).map((one) => ({
        value: one.id,
        label: one.orderNo ?? one.id,
      })),
    [salesOrders.items],
  );

  const query = useMemo(
    () =>
      searchOf({
        status,
        workCenterId,
        salesOrderId,
        from,
        to,
        page,
        pageSize,
      }),
    [status, workCenterId, salesOrderId, from, to, page, pageSize],
  );

  const [retry, setRetry] = useState(0);
  const key = `${query}#${retry}`;
  const [state, setState] = useState<{
    readonly key: string;
    readonly result?: BoardList;
    readonly error?: unknown;
  }>();
  const current = state?.key === key ? state : undefined;
  const result = current?.result;
  const error = current?.error;
  const pending = !view.isPending && view.can && current === undefined;

  useEffect(() => {
    if (view.isPending || !view.can) return;
    const controller = new AbortController();
    void api
      .request<BoardList>({
        path: `production/board?${query}`,
        signal: controller.signal,
      })
      .then((next) => {
        if (!controller.signal.aborted) setState({ key, result: next });
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setState({ key, error: cause });
      });
    return () => controller.abort();
  }, [api, query, key, view.isPending, view.can]);

  const update = (patch: Readonly<Record<string, string | number>>): void => {
    const next = new URLSearchParams(searchParams);
    if (!('page' in patch)) next.delete('page');
    for (const [key, value] of Object.entries(patch)) {
      if (value === '' || (key === 'page' && value === 1)) next.delete(key);
      else next.set(key, String(value));
    }
    setSearchParams(next);
  };

  const filterChips: FilterChip[] = [
    ...(status
      ? [
          {
            id: 'status',
            label: t(`productionBoard.status.${status}`),
            remove: () => update({ status: '', page: 1 }),
          },
        ]
      : []),
    ...(workCenterId
      ? [
          {
            id: 'workCenterId',
            label:
              workCenterOptions.find((option) => option.value === workCenterId)
                ?.label ?? workCenterId,
            remove: () => update({ workCenterId: '', page: 1 }),
          },
        ]
      : []),
    ...(salesOrderId
      ? [
          {
            id: 'salesOrderId',
            label:
              salesOrderOptions.find((option) => option.value === salesOrderId)
                ?.label ?? salesOrderId,
            remove: () => update({ salesOrderId: '', page: 1 }),
          },
        ]
      : []),
    ...(from || to
      ? [
          {
            id: 'date',
            label:
              from && to
                ? t('erp.list.dateRangeChip', { from, to })
                : from
                  ? t('erp.list.dateFromChip', { from })
                  : t('erp.list.dateToChip', { to }),
            remove: () => update({ from: '', to: '', page: 1 }),
          },
        ]
      : []),
  ];

  const columns = useMemo<ColumnDef<BoardRow>[]>(
    () => [
      {
        id: 'docNo',
        header: t('productionBoard.columns.docNo'),
        cell: ({ row }) => (
          <span className='block min-w-0 break-words font-medium'>
            {row.original.docNo}
          </span>
        ),
      },
      {
        id: 'product',
        header: t('productionBoard.columns.product'),
        cell: ({ row }) => {
          const product = row.original.product;
          return (
            <span className='flex min-w-0 flex-col gap-0.5'>
              <span className='break-words'>
                {product.code} {product.name}
              </span>
              <span className='break-words text-xs text-muted-foreground'>
                {product.spec ?? '—'} · {unitName(dictionaries.data, product.unitCode)}
              </span>
            </span>
          );
        },
      },
      {
        id: 'salesOrderNo',
        header: t('productionBoard.columns.salesOrderNo'),
        cell: ({ row }) => (
          <span className='block min-w-0 break-words'>
            {row.original.salesOrderNo ?? '—'}
          </span>
        ),
      },
      {
        id: 'status',
        header: t('productionBoard.columns.status'),
        cell: ({ row }) => {
          const status = row.original.status;
          const label = WORK_ORDER_STATUSES.includes(status as WorkOrderStatus)
            ? t(`productionBoard.status.${status}`)
            : status;
          return (
            <StatusBadge
              tone={toneOf(status)}
              size='sm'
              className='min-w-0 shrink'
            >
              <span className='truncate'>{label}</span>
            </StatusBadge>
          );
        },
      },
      {
        id: 'planQty',
        header: t('productionBoard.columns.planQty'),
        cell: ({ row }) => (
          <span className='block text-right tabular-nums'>
            {qtyText(row.original.planQty, locale)}
          </span>
        ),
      },
      {
        id: 'goodQty',
        header: t('productionBoard.columns.goodQty'),
        cell: ({ row }) => (
          <span className='block text-right tabular-nums'>
            {qtyText(row.original.goodQty, locale)}
          </span>
        ),
      },
      {
        id: 'badQty',
        header: t('productionBoard.columns.badQty'),
        cell: ({ row }) => (
          <span className='block text-right tabular-nums'>
            {qtyText(row.original.badQty, locale)}
          </span>
        ),
      },
      {
        id: 'progressPct',
        header: t('productionBoard.columns.progressPct'),
        cell: ({ row }) => (
          <span className='block text-right tabular-nums'>
            {percentText(row.original.progressPct, locale)}
          </span>
        ),
      },
      {
        id: 'workCenterName',
        header: t('productionBoard.columns.workCenterName'),
        cell: ({ row }) => (
          <span className='block min-w-0 break-words'>
            {row.original.workCenterName ?? '—'}
          </span>
        ),
      },
    ],
    [ t, locale, dictionaries.data ],
  );

  const totals = result?.totals ?? EMPTY_TOTALS;
  const tiles = [
    {
      key: 'plan',
      label: 'productionBoard.totals.plan',
      value: totals.planQty,
    },
    {
      key: 'good',
      label: 'productionBoard.totals.good',
      value: totals.goodQty,
    },
    { key: 'bad', label: 'productionBoard.totals.bad', value: totals.badQty },
    {
      key: 'orders',
      label: 'productionBoard.totals.orders',
      value: totals.orders,
    },
  ] as const;

  return (
    <ListPage
      title={t('navigation.productionBoard')}
      description={t('productionBoard.description')}
    >
      {view.isPending ? (
        <p className='text-sm'>{t('productionBoard.loading')}</p>
      ) : null}
      {!view.isPending && !view.can ? (
        <p role='alert' className='text-sm text-destructive'>
          {t('productionBoard.denied')}
        </p>
      ) : (
        <div className='flex flex-col gap-4'>
          {result !== undefined ? (
            <section
              data-testid='board-totals'
              aria-label={t('productionBoard.totals.title')}
              className='flex flex-col gap-2'
            >
              <div className='grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4'>
                {tiles.map((tile) => (
                  <Card key={tile.key}>
                    <CardHeader className='pb-2'>
                      <CardTitle className='text-sm font-medium'>
                        {t(tile.label)}
                      </CardTitle>
                    </CardHeader>
                    <CardContent
                      data-testid={`board-total-${tile.key}`}
                      className='text-lg font-semibold tabular-nums'
                    >
                      {qtyText(tile.value, locale)}
                    </CardContent>
                  </Card>
                ))}
              </div>
            </section>
          ) : null}

          <DataTable<BoardRow>
            columns={columns}
            data={result?.items ?? []}
            manualPagination
            rowCount={result?.total ?? 0}
            paginationState={{ pageIndex: page - 1, pageSize }}
            onPaginationChange={(updater) => {
              const next =
                typeof updater === 'function'
                  ? updater({ pageIndex: page - 1, pageSize })
                  : updater;
              update({ page: next.pageIndex + 1, pageSize: next.pageSize });
            }}
            pageSizeOptions={[20, 50, 100]}
            loading={pending}
            loadingIdentity={query}
            listState={resolveListState(
              { data: result, error, isPending: pending },
              result?.items.length ?? 0,
            )}
            onRetry={() => setRetry((value) => value + 1)}
            emptyMessage={t('productionBoard.empty')}
            filtered={[status, workCenterId, salesOrderId, from, to].some(
              (value) => value !== '',
            )}
            onClearFilters={() => setSearchParams(new URLSearchParams())}
            filterCount={filterChips.length}
            filterPanel={
              filterChips.length > 0 ? (
                <ActiveFilterChips
                  chips={filterChips}
                  onClear={() => setSearchParams(new URLSearchParams())}
                />
              ) : undefined
            }
            filters={
              <FilterRow>
                <SelectFilter
                  label={t('productionBoard.filters.status')}
                  value={status}
                  options={WORK_ORDER_STATUSES.map((item) => ({
                    value: item,
                    label: t(`productionBoard.status.${item}`),
                  }))}
                  onChange={(value) => update({ status: value })}
                />
                <SelectFilter
                  label={t('productionBoard.filters.workCenterId')}
                  value={workCenterId}
                  options={workCenterOptions}
                  onChange={(value) => update({ workCenterId: value })}
                />
                <SelectFilter
                  label={t('productionBoard.filters.salesOrderId')}
                  value={salesOrderId}
                  options={salesOrderOptions}
                  onChange={(value) => update({ salesOrderId: value })}
                />
                <FilterInput
                  label={t('productionBoard.filters.from')}
                  value={from}
                  testId='board-filter-from'
                  onChange={(value) => update({ from: value })}
                />
                <FilterInput
                  label={t('productionBoard.filters.to')}
                  value={to}
                  testId='board-filter-to'
                  onChange={(value) => update({ to: value })}
                />
              </FilterRow>
            }
            showSelectedCount={false}
          />
        </div>
      )}
    </ListPage>
  );
}
