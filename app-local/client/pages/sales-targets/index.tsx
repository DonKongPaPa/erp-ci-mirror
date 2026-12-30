import { resolveListState } from '@nocobase/app-client';
import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { DownloadIcon } from 'lucide-react';
import { useCallback, useMemo, type ReactElement } from 'react';
import { Link, Outlet, useLocation, useSearchParams } from 'react-router';

import { DataTable } from '#components/data-table';
import { DataTableFilter } from '#components/data-table/filters';
import {
  downloadCsv,
  toCsv,
  type ExportColumn,
} from '#components/erp/list-import-export-csv';
import {
  ActiveFilterChips,
  ListPage,
  NewButton,
  type FilterChip,
} from '#components/erp/list-page';
import {
  departmentChoices,
  useDepartmentOptions,
} from '#components/erp/options';
import { RowActions } from '#components/row-actions';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';
import { moneyText, qtyText } from '#lib/format';

import type { TargetMetric } from './client.js';
import {
  MONTHS,
  employeeRows,
  yearOf,
  type EmployeeGoalRow,
} from './model.js';
import { SALES_TARGETS_RESOURCE } from './page-id.js';
import { useSalesTargets } from './use-targets.js';

const DASH = '—';
const ALL = '__all__';
const CURRENT_YEAR = String(new Date().getFullYear());

/** 员工目标管理页：两级表头（部门/员工 + 全年/四季度/12 个月），筛选全部记在地址栏。 */
export default function SalesTargetsPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const { session } = useAuthentication();
  const location = useLocation();
  const view = useCan({ resource: SALES_TARGETS_RESOURCE, action: 'view' });
  const create = useCan({ resource: SALES_TARGETS_RESOURCE, action: 'create' });
  const update = useCan({ resource: SALES_TARGETS_RESOURCE, action: 'update' });
  const allScope = useCan({ resource: SALES_TARGETS_RESOURCE, action: 'viewAll' });
  const price = useCan({
    resource: { type: 'composite', id: 'salesOrders' },
    action: 'viewPrice',
  });
  const bizOptions = useCan({
    resource: { type: 'composite', id: 'bizOptions' },
    action: 'view',
  });
  const departments = useDepartmentOptions(bizOptions.can);
  const list = useSalesTargets(view.can && !view.isPending);
  const [params, setParams] = useSearchParams();

  const items = useMemo(() => list.data?.items ?? [], [list.data?.items]);
  const yearOptions = useMemo(() => {
    const years = new Set(items.map((row) => yearOf(row.periodKey)));
    if (years.size === 0) years.add(CURRENT_YEAR);
    return [...years].sort((left, right) => Number(right) - Number(left));
  }, [items]);
  const requestedYear = params.get('year') ?? '';
  const year = /^\d{4}$/u.test(requestedYear)
    ? requestedYear
    : (yearOptions[0] ?? CURRENT_YEAR);
  const metric: TargetMetric =
    price.can && params.get('metric') !== 'qty' ? 'amount' : 'qty';
  const departmentId = params.get('departmentId') ?? '';
  const userId = params.get('userId') ?? '';
  // 部门随目标的员工引用一起回来（R028-02 后不再靠人员选项枚举全体名单）。
  const personById = useMemo(() => {
    const map = new Map<
      string,
      { readonly departmentId: string | null; readonly departmentName: string | null }
    >();
    for (const row of items) {
      if (row.user === null) continue;
      map.set(row.userId, {
        departmentId: row.user.departmentId,
        departmentName: row.user.departmentName,
      });
    }
    return map;
  }, [items]);
  const filteredByDepartment =
    departmentId === ''
      ? items
      : items.filter(
          (row) => personById.get(row.userId)?.departmentId === departmentId,
        );
  const visibleRows =
    userId === ''
      ? filteredByDepartment
      : filteredByDepartment.filter((row) => row.userId === userId);
  const rows = useMemo(
    () => employeeRows(visibleRows, year, metric, personById),
    [visibleRows, year, metric, personById],
  );
  const employeeOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const row of filteredByDepartment) {
      if (yearOf(row.periodKey) !== year) continue;
      seen.set(row.userId, row.user?.name ?? row.userId);
    }
    return [...seen.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((left, right) => left.label.localeCompare(right.label));
  }, [filteredByDepartment, year]);
  const departmentOptions = useMemo(
    () => departmentChoices(departments.items),
    [departments.items],
  );
  const pageOptions = useMemo(
    () => [...new Set([year, ...yearOptions])]
      .sort((left, right) => Number(right) - Number(left))
      .map((value) => ({ value, label: value })),
    [year, yearOptions],
  );
  const setParam = (key: string, value: string): void => {
    const next = new URLSearchParams(params);
    if (value === '') next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  };
  const clearFilters = (): void => {
    const next = new URLSearchParams(params);
    next.delete('departmentId');
    next.delete('userId');
    next.delete('metric');
    next.delete('year');
    setParams(next, { replace: true });
  };
  const metricParam = params.get('metric') ?? '';
  const yearParam = params.get('year') ?? '';
  const filterChips: FilterChip[] = [
    ...(/^\d{4}$/u.test(yearParam)
      ? [
          {
            id: 'year',
            label: yearParam,
            remove: () => setParam('year', ''),
          },
        ]
      : []),
    ...(metricParam
      ? [
          {
            id: 'metric',
            label: t(
              `salesTargets.metric.${metricParam === 'qty' ? 'qty' : 'amount'}`,
            ),
            remove: () => setParam('metric', ''),
          },
        ]
      : []),
    ...(departmentId
      ? [
          {
            id: 'departmentId',
            label:
              departmentOptions.find((option) => option.value === departmentId)
                ?.label ?? departmentId,
            remove: () => setParam('departmentId', ''),
          },
        ]
      : []),
    ...(userId
      ? [
          {
            id: 'userId',
            label:
              employeeOptions.find((option) => option.value === userId)
                ?.label ?? userId,
            remove: () => setParam('userId', ''),
          },
        ]
      : []),
  ];
  const filtered = filterChips.length > 0;
  const display = useCallback(
    (value: number | null): string => {
      if (value === null) return DASH;
      return metric === 'qty' ? qtyText(value, locale) : moneyText(value, locale);
    },
    [metric, locale],
  );

  const columns = useMemo<ColumnDef<EmployeeGoalRow>[]>(() => {
    const cell = (value: number | null): ReactElement => (
      <span className='tabular-nums'>{display(value)}</span>
    );
    const monthColumns: ColumnDef<EmployeeGoalRow>[] = MONTHS.map((month, index) => ({
      id: `month-${month}`,
      header: t('salesTargets.columns.month', { month }),
      enableSorting: false,
      cell: ({ row }) => cell(row.original.months[index]),
    }));
    return [
      {
        id: 'department',
        header: t('salesTargets.columns.department'),
        enableSorting: false,
        cell: ({ row }) => <span className='min-w-0'>{row.original.department}</span>,
      },
      {
        id: 'employee',
        header: t('salesTargets.columns.employee'),
        enableSorting: false,
        cell: ({ row }) => <span className='min-w-0'>{row.original.name}</span>,
      },
      {
        id: 'annual',
        header: t('salesTargets.columns.annual'),
        enableSorting: false,
        cell: ({ row }) => cell(row.original.annual),
      },
      ...[1, 2, 3, 4].map((quarter) => ({
        id: `quarter-${quarter}`,
        header: t('salesTargets.columns.quarter', { quarter }),
        enableSorting: false,
        columns: monthColumns.slice((quarter - 1) * 3, quarter * 3),
      })),
      {
        id: 'actions',
        header: () => <span className='sr-only'>{t('salesTargets.actions.label')}</span>,
        enableSorting: false,
        cell: ({ row }) => {
          const canEdit =
            update.can &&
            (allScope.can || row.original.userId === session?.user?.id);
          return (
            <RowActions
              label={t('erp.fields.actionsFor', { name: row.original.name })}
              actions={[
                canEdit && {
                  key: 'edit',
                  label: t('erp.actions.edit'),
                  render: (
                    <Link
                      to={{
                        pathname: `${encodeURIComponent(row.original.userId)}/${year}/edit`,
                        search: location.search,
                      }}
                    />
                  ),
                },
              ]}
            />
          );
        },
      },
    ];
  }, [
    t,
    display,
    update.can,
    allScope.can,
    session?.user?.id,
    year,
    location.search,
  ]);

  /** 导出当前筛选与范围下的行；列与表格同源（部门/员工/全年/四季度/12 月）。 */
  const exportCsv = useCallback(() => {
    const columns: ExportColumn<EmployeeGoalRow>[] = [
      {
        key: 'department',
        label: t('salesTargets.columns.department'),
        value: (row) => row.department,
      },
      {
        key: 'employee',
        label: t('salesTargets.columns.employee'),
        value: (row) => row.name,
      },
      {
        key: 'annual',
        label: t('salesTargets.columns.annual'),
        value: (row) => display(row.annual),
      },
      ...[1, 2, 3, 4].map((quarter) => ({
        key: `quarter-${quarter}`,
        label: t('salesTargets.columns.quarter', { quarter }),
        value: (row: EmployeeGoalRow) => display(row.quarters[quarter - 1] ?? null),
      })),
      ...MONTHS.map((month, index) => ({
        key: `month-${month}`,
        label: t('salesTargets.columns.month', { month }),
        value: (row: EmployeeGoalRow) => display(row.months[index] ?? null),
      })),
    ];
    downloadCsv(`${t('salesTargets.title')}.csv`, toCsv(columns, rows));
  }, [t, display, rows]);

  const listState = view.isPending
    ? undefined
    : resolveListState(
        {
          data: list.data,
          error: list.error,
          isPending: list.loading && list.data === undefined,
        },
        rows.length,
        filtered,
      );
  const partial =
    (list.data?.total ?? 0) > (list.data?.items.length ?? 0);

  return (
    <ListPage
      title={t('salesTargets.title')}
      description={t('salesTargets.description')}
      actions={
        view.can || create.can ? (
          <div className='flex items-center gap-2'>
            {view.can ? (
              <Button size='sm' variant='outline' onClick={exportCsv}>
                <DownloadIcon data-icon='inline-start' aria-hidden='true' />
                {t('salesTargets.actions.export')}
              </Button>
            ) : null}
            {create.can ? (
              <NewButton to='new' label={t('salesTargets.actions.new')} />
            ) : null}
          </div>
        ) : undefined
      }
    >
      {partial ? (
        <Alert>
          <AlertDescription>
            {t('salesTargets.loadedPartial', { count: items.length })}
          </AlertDescription>
        </Alert>
      ) : null}
      {!view.isPending && !view.can ? (
        <Alert variant='destructive'>
          <AlertDescription>{t('salesTargets.noView')}</AlertDescription>
        </Alert>
      ) : (
        <DataTable<EmployeeGoalRow>
          columns={columns}
          data={rows}
          getRowId={(row) => row.userId}
          loading={list.loading}
          loadingIdentity={`${year}:${metric}:${departmentId}:${userId}`}
          listState={listState}
          onRetry={list.reload}
          onClearFilters={filtered ? clearFilters : undefined}
          filtered={filtered}
          filters={
            <>
              <DataTableFilter label={t('salesTargets.filters.year')}>
                <Select
                  items={pageOptions}
                  value={year}
                  onValueChange={(next) => setParam('year', String(next))}
                >
                  <SelectTrigger
                    aria-label={t('salesTargets.filters.year')}
                    className='w-full'
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {pageOptions.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </DataTableFilter>
              <DataTableFilter label={t('salesTargets.filters.metric')}>
                <Select
                  items={[
                    { value: 'amount', label: t('salesTargets.metric.amount') },
                    { value: 'qty', label: t('salesTargets.metric.qty') },
                  ]}
                  value={metric}
                  disabled={!price.can}
                  onValueChange={(next) =>
                    setParam('metric', String(next) === 'qty' ? 'qty' : 'amount')
                  }
                >
                  <SelectTrigger
                    aria-label={t('salesTargets.filters.metric')}
                    className='w-full'
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value='amount' disabled={!price.can}>
                      {t('salesTargets.metric.amount')}
                    </SelectItem>
                    <SelectItem value='qty'>{t('salesTargets.metric.qty')}</SelectItem>
                  </SelectContent>
                </Select>
              </DataTableFilter>
              {bizOptions.can ? (
                <DataTableFilter label={t('salesTargets.filters.department')}>
                  <Select
                    items={[
                      { value: ALL, label: t('salesTargets.filters.all') },
                      ...departmentOptions,
                    ]}
                    value={departmentId || ALL}
                    onValueChange={(next) =>
                      setParam(
                        'departmentId',
                        String(next) === ALL ? '' : String(next),
                      )
                    }
                  >
                    <SelectTrigger
                      aria-label={t('salesTargets.filters.department')}
                      className='w-full'
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className='w-auto max-w-[min(var(--container-sm),var(--available-width))] min-w-(--anchor-width) [&_[data-slot=select-item]>:first-child]:whitespace-normal'>
                      {[
                        { value: ALL, label: t('salesTargets.filters.all') },
                        ...departmentOptions,
                      ].map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </DataTableFilter>
              ) : null}
              <DataTableFilter label={t('salesTargets.filters.employee')}>
                <Select
                  items={[
                    { value: ALL, label: t('salesTargets.filters.all') },
                    ...employeeOptions,
                  ]}
                  value={userId || ALL}
                  onValueChange={(next) =>
                    setParam('userId', String(next) === ALL ? '' : String(next))
                  }
                >
                  <SelectTrigger
                    aria-label={t('salesTargets.filters.employee')}
                    className='w-full'
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className='w-auto max-w-[min(var(--container-sm),var(--available-width))] min-w-(--anchor-width)'>
                    {[
                      { value: ALL, label: t('salesTargets.filters.all') },
                      ...employeeOptions,
                    ].map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </DataTableFilter>
            </>
          }
          filterCount={filterChips.length}
          filterPanel={
            filterChips.length > 0 ? (
              <ActiveFilterChips
                chips={filterChips}
                onClear={clearFilters}
              />
            ) : undefined
          }
          pagination={false}
          emptyMessage={t('salesTargets.empty')}
          renderCard={(row) => (
            <article className='flex flex-col gap-1 rounded-lg border border-border bg-card p-4 text-sm'>
              <span className='font-medium'>{row.original.name}</span>
              <span className='text-xs text-muted-foreground'>
                {row.original.department}
              </span>
              <span>
                {t('salesTargets.columns.annual')}:{' '}
                <span className='tabular-nums'>{display(row.original.annual)}</span>
              </span>
              <div className='grid grid-cols-2 gap-1 text-xs'>
                {[1, 2, 3, 4].map((quarter) => (
                  <span key={quarter}>
                    {t('salesTargets.columns.quarter', { quarter })}:{' '}
                    {display(row.original.quarters[quarter - 1] ?? null)}
                  </span>
                ))}
              </div>
            </article>
          )}
        />
      )}
      <Outlet />
    </ListPage>
  );
}
