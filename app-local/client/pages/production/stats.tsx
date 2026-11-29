import {
  ApiClientError,
  resolveListState,
  useApiClient,
} from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { ChartNoAxesCombined } from 'lucide-react';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import { useSearchParams } from 'react-router';

import { DataTable } from '#components/data-table';
import { DateField } from '#components/erp/date-field';
import { ListPage } from '#components/erp/list-page';
import { Card, CardContent } from '#components/ui/card';
import { Input } from '#components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';

import {
  DASHBOARD_DIMENSIONS,
  hoursText,
  qtyText,
  searchOf,
  percentText,
  type DashboardRuleReason,
  type StatList,
  type StatRow,
} from './model.js';

const DASHBOARD = {
  resource: { type: 'composite', id: 'productionDashboards' },
  action: 'view',
} as const;

/** 四个服务端规则码都给中文/英文引导；不把 error.message 原文显示给用户。 */
const RULE_HINTS: Readonly<Record<DashboardRuleReason, string>> = {
  PROD_DASH_DIMENSION_INVALID: 'productionStats.rules.dimensionInvalid',
  PROD_DASH_RANGE_INVALID: 'productionStats.rules.rangeInvalid',
  PROD_DASH_PAGE_INVALID: 'productionStats.rules.pageInvalid',
  PROD_DASH_FORBIDDEN: 'productionStats.rules.forbidden',
};

function hintKeyOf(error: unknown): string | undefined {
  if (!(error instanceof ApiClientError)) return undefined;
  const reason = error.reason;
  if (reason === undefined || !(reason in RULE_HINTS)) return undefined;
  return RULE_HINTS[reason as DashboardRuleReason];
}

function pageOf(value: string | null, fallback: number): number {
  if (value === null) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 100
    ? parsed
    : fallback;
}

/** R-091 生产统计看板：维度与日期是必填前置，缺任一项只给引导、不发请求。 */
export default function ProductionStatsPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const view = useCan(DASHBOARD);
  const [searchParams, setSearchParams] = useSearchParams();
  // React Router 7 的 setSearchParams 就算传函数，也是在当次渲染的 searchParams 闭包上算的。
  // 同一批里连着改两个条件时，后一次会盖掉前一次，所以这里自己留一份最新的条件整体写回。
  const paramsRef = useRef(searchParams);
  useEffect(() => {
    paramsRef.current = searchParams;
  }, [searchParams]);

  const dimension = searchParams.get('dimension') ?? '';
  const from = searchParams.get('from') ?? '';
  const to = searchParams.get('to') ?? '';
  const workCenterId = searchParams.get('workCenterId') ?? '';
  const page = pageOf(searchParams.get('page'), 1);
  const pageSize = pageOf(searchParams.get('pageSize'), 20);
  const ready = dimension !== '' && from !== '' && to !== '';

  const query = useMemo(
    () =>
      searchOf({
        dimension,
        from,
        to,
        workCenterId,
        page,
        pageSize,
      }),
    [dimension, from, to, workCenterId, page, pageSize],
  );

  const [retry, setRetry] = useState(0);
  const key = `${query}#${retry}`;
  const [state, setState] = useState<{
    readonly key: string;
    readonly result?: StatList;
    readonly error?: unknown;
  }>();
  const current = state?.key === key ? state : undefined;
  const result = current?.result;
  const error = current?.error;
  const pending = ready && !view.isPending && view.can && current === undefined;

  useEffect(() => {
    if (view.isPending || !view.can || !ready) return;
    const controller = new AbortController();
    void api
      .request<StatList>({
        path: `production/stats?${query}`,
        signal: controller.signal,
      })
      .then((next) => {
        if (!controller.signal.aborted) setState({ key, result: next });
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setState({ key, error: cause });
      });
    return () => controller.abort();
  }, [api, query, key, view.isPending, view.can, ready]);

  const update = (patch: Readonly<Record<string, string | number>>): void => {
    const next = new URLSearchParams(paramsRef.current);
    for (const [key, value] of Object.entries(patch)) {
      if (value === '' || (key === 'page' && value === 1)) next.delete(key);
      else next.set(key, String(value));
    }
    paramsRef.current = next;
    setSearchParams(next);
  };

  const columns = useMemo<ColumnDef<StatRow>[]>(
    () => [
      {
        id: 'label',
        header: t('productionStats.columns.label'),
        cell: ({ row }) => (
          <span className='block min-w-0 break-words font-medium'>
            {row.original.label || '—'}
          </span>
        ),
      },
      {
        id: 'outputQty',
        header: t('productionStats.columns.outputQty'),
        cell: ({ row }) => (
          <span className='block text-right tabular-nums'>
            {qtyText(row.original.outputQty, locale)}
          </span>
        ),
      },
      {
        id: 'goodQty',
        header: t('productionStats.columns.goodQty'),
        cell: ({ row }) => (
          <span className='block text-right tabular-nums'>
            {qtyText(row.original.goodQty, locale)}
          </span>
        ),
      },
      {
        id: 'badQty',
        header: t('productionStats.columns.badQty'),
        cell: ({ row }) => (
          <span className='block text-right tabular-nums'>
            {qtyText(row.original.badQty, locale)}
          </span>
        ),
      },
      {
        id: 'goodRate',
        header: t('productionStats.columns.goodRate'),
        cell: ({ row }) => (
          <span className='block text-right tabular-nums'>
            {percentText(row.original.goodRate, locale)}
          </span>
        ),
      },
      {
        id: 'hours',
        header: t('productionStats.columns.hours'),
        cell: ({ row }) => (
          <span className='block text-right tabular-nums'>
            {hoursText(row.original.hours, locale)}
          </span>
        ),
      },
    ],
    [t, locale],
  );

  const hint = hintKeyOf(error);
  const options = DASHBOARD_DIMENSIONS.map((item) => ({
    value: item,
    label: t(`productionStats.dimensions.${item}`),
  }));

  return (
    <ListPage
      title={t('navigation.productionStats')}
      description={t('productionStats.description')}
    >
      {view.isPending ? (
        <p className='text-sm'>{t('productionStats.loading')}</p>
      ) : null}
      {!view.isPending && !view.can ? (
        <p role='alert' className='text-sm text-destructive'>
          {t('productionStats.denied')}
        </p>
      ) : (
        <div className='flex flex-col gap-4'>
          <Card>
            <CardContent className='flex flex-col gap-4'>
              <div className='flex min-w-0 flex-col gap-1.5'>
                <span className='text-sm font-medium'>
                  {t('productionStats.dimension')}
                </span>
                <Select
                  items={options}
                  value={dimension === '' ? null : dimension}
                  onValueChange={(value) =>
                    update({ dimension: String(value), page: 1 })
                  }
                >
                  <SelectTrigger
                    className='w-full'
                    aria-label={t('productionStats.dimension')}
                  >
                    <SelectValue
                      placeholder={t('productionStats.dimensionPlaceholder')}
                    />
                  </SelectTrigger>
                  <SelectContent className='w-auto max-w-[min(var(--container-sm),var(--available-width))] min-w-(--anchor-width) [&_[data-slot=select-item]>:first-child]:whitespace-normal'>
                    {options.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className='grid grid-cols-1 gap-3 md:grid-cols-3'>
                <label className='flex min-w-0 flex-col gap-1.5'>
                  <span className='text-sm font-medium'>
                    {t('productionStats.from')}
                  </span>
                  <DateField
                    testId='stats-from'
                    ariaLabel={t('productionStats.from')}
                    value={from}
                    onChange={(next) => update({ from: next, page: 1 })}
                  />
                </label>
                <label className='flex min-w-0 flex-col gap-1.5'>
                  <span className='text-sm font-medium'>
                    {t('productionStats.to')}
                  </span>
                  <DateField
                    testId='stats-to'
                    ariaLabel={t('productionStats.to')}
                    value={to}
                    onChange={(next) => update({ to: next, page: 1 })}
                  />
                </label>
                <label className='flex min-w-0 flex-col gap-1.5'>
                  <span className='text-sm font-medium'>
                    {t('productionStats.workCenterId')}
                  </span>
                  <Input
                    data-testid='stats-work-center'
                    value={workCenterId}
                    onChange={(event) =>
                      update({
                        workCenterId: event.currentTarget.value,
                        page: 1,
                      })
                    }
                  />
                </label>
              </div>
            </CardContent>
          </Card>

          {!ready ? (
            <Card>
              <CardContent className='flex flex-col gap-2 text-sm text-muted-foreground'>
                <ChartNoAxesCombined aria-hidden='true' className='size-4' />
                <span>
                  {t(
                    dimension === ''
                      ? 'productionStats.guidanceDimension'
                      : 'productionStats.guidanceDates',
                  )}
                </span>
              </CardContent>
            </Card>
          ) : (
            <section className='flex flex-col gap-2'>
              {error !== undefined ? (
                <p role='alert' className='text-sm text-destructive'>
                  {t(hint ?? 'productionStats.loadFailed')}
                </p>
              ) : null}
              <DataTable<StatRow>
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
                emptyMessage={t('productionStats.empty')}
                filtered={workCenterId !== ''}
                onClearFilters={() => update({ workCenterId: '' })}
                filterCount={workCenterId === '' ? 0 : 1}
                showSelectedCount={false}
              />
            </section>
          )}
        </div>
      )}
    </ListPage>
  );
}
