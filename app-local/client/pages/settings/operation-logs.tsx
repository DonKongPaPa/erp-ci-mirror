import {
  ApiClientError,
  resolveListState,
  useApiClient,
} from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';

import { DataTable, DataTableColumnHeader, DataTableFilter } from '#components/data-table';
import { DateTimeRangeField } from '#components/erp/date-time-range-field';
import {
  presetRange,
  type DateTimeRangeValue,
} from '#components/erp/date-time-range';
import { DetailFields, type DetailField } from '#components/erp/detail';
import {
  ActiveFilterChips,
  ListPage,
  ListSearch,
  type FilterChip,
} from '#components/erp/list-page';
import { usePersonOption } from '#components/erp/options';
import { PersonSelect } from '#components/erp/person-select';
import { ChangeCell } from '#components/erp/operation-log-change-cell';
import {
  changeSummaryText,
  type OperationLog,
  type OperationLogPage,
} from '#components/erp/operation-log-shared';
import { SearchSelect, type SearchChoice, type SearchSelectLabels } from '#components/erp/search-select';
import { personSelectLabels } from '#components/erp/select-labels';
import { StatusBadge } from '#components/status-badge';
import { Button } from '#components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '#components/ui/sheet';
import { useListData } from '#hooks/use-list-data';
import { useTableUrlState } from '#hooks/use-table-url-state';
import { dateTimeSecondsText } from '#lib/format';

const PAGE_SIZE_OPTIONS = [20, 50, 100] as const;
const TIME_ALL = 'all';
const NARROW_QUERY = '(max-width: 767px)';
/** 与 DataTable 卡片同一档断点：容器或视口窄于 768px 时详情走底部弹层。 */
const CARD_WIDTH = 768;
const EMPTY_LOGS: readonly OperationLog[] = [];

interface OperationLogOptions {
  readonly docTypes: readonly string[];
  readonly actions: readonly string[];
}

function narrowMedia(): MediaQueryList | undefined {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function'
    ? window.matchMedia(NARROW_QUERY)
    : undefined;
}

/** 与 DataTable 卡片、FilterPanel 同一档断点：767px 以下详情走底部弹层。 */
function useNarrowViewport(): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    const media = narrowMedia();
    if (typeof media?.addEventListener !== 'function') return () => {};
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return useSyncExternalStore(
    subscribe,
    () => narrowMedia()?.matches === true,
    () => false,
  );
}

/** 与 DataTable 卡片同一判断：观察列表容器的宽度，窄于 768px 也按卡片形态处理。 */
function useNarrowContainer(): [
  (element: HTMLDivElement | null) => void,
  boolean,
] {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState<number>();
  useEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const measured = entries?.[0]?.contentRect.width;
      if (typeof measured === 'number') setWidth(measured);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, width !== undefined && width > 0 && width < CARD_WIDTH];
}

/** 筛选选项来自服务端登记表，不在页面里写死码清单。 */
function useOperationLogOptions(): {
  readonly data?: OperationLogOptions;
  readonly error?: unknown;
  readonly loading: boolean;
  readonly reload: () => void;
} {
  const api = useApiClient();
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{
    data?: OperationLogOptions;
    error?: unknown;
  }>({});
  useEffect(() => {
    const controller = new AbortController();
    api
      .request<OperationLogOptions>({
        path: 'operation-logs/options',
        signal: controller.signal,
      })
      .then(
        (data) => {
          if (!controller.signal.aborted) setState({ data });
        },
        (error: unknown) => {
          if (!controller.signal.aborted) setState({ error });
        },
      );
    return () => controller.abort();
  }, [api, revision]);
  const reload = useCallback(() => {
    setState({});
    setRevision((value) => value + 1);
  }, []);
  return {
    data: state.data,
    error: state.error,
    loading: state.data === undefined && state.error === undefined,
    reload,
  };
}

function LogDetailSheet({
  entry,
  open,
  narrow,
  onOpenChange,
}: {
  readonly entry: OperationLog | undefined;
  readonly open: boolean;
  readonly narrow: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactElement {
  const { t } = useTranslation();
  const fields: (DetailField | false)[] = entry
    ? [
        {
          label: t('operationLog.fields.at'),
          value: dateTimeSecondsText(entry.at),
        },
        {
          label: t('operationLog.fields.actor'),
          value: <span className='wrap-anywhere'>{entry.actor.actorName}</span>,
        },
        {
          label: t('operationLog.fields.docType'),
          value: t(`operationLog.docTypes.${entry.docType}`, {
            defaultValue: entry.docType,
          }),
        },
        {
          label: t('operationLog.fields.docNo'),
          value: entry.docNo,
        },
        {
          label: t('operationLog.fields.action'),
          value: t(`operationLog.actions.${entry.action}`, {
            defaultValue: entry.action,
          }),
        },
        {
          label: t('operationLog.fields.reason'),
          value: entry.reason,
        },
        {
          label: t('operationLog.fields.changeSummary'),
          value: <ChangeCell value={entry.changeSummary} />,
          wide: true,
        },
        {
          label: t('operationLog.fields.requestId'),
          value: entry.requestId,
          wide: true,
        },
      ]
    : [];
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side={narrow ? 'bottom' : 'right'}
        className={
          narrow
            ? 'max-h-dvh gap-0'
            : 'w-full gap-0 data-[side=right]:sm:max-w-xl'
        }
      >
        <SheetHeader>
          <SheetTitle>{t('operationLog.details.title')}</SheetTitle>
          <SheetDescription>
            {t('operationLog.details.description')}
          </SheetDescription>
        </SheetHeader>
        <div className='min-h-0 flex-1 overflow-y-auto px-4 pb-4'>
          {entry ? <DetailFields fields={fields} /> : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/**
 * R-079 全局查询页：`operationLogs.query` 能查所有人的写操作摘要。
 * 按查的用途用表格（单据详情页签仍是时间线）：时间到秒、时间范围精确到秒，
 * 单据类型与动作是可搜索的下拉；筛选、页码、排序都写进地址栏。
 */
export default function OperationLogsPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const [params, setParams] = useSearchParams();
  const narrowViewport = useNarrowViewport();
  const [setContainer, narrowContainer] = useNarrowContainer();
  const narrow = narrowViewport || narrowContainer;
  const optionsView = useCan({
    resource: { type: 'composite', id: 'bizOptions' },
    action: 'view',
  });
  const logOptions = useOperationLogOptions();
  const table = useTableUrlState({
    sortColumns: ['at'],
    defaultPageSize: 20,
    pageSizeOptions: PAGE_SIZE_OPTIONS,
    defaultSorting: [{ id: 'at', desc: true }],
    rowCount: undefined,
  });

  const actorId = params.get('actorId') ?? '';
  const docType = params.get('docType') ?? '';
  const action = params.get('action') ?? '';
  const q = params.get('q') ?? '';
  const fromParam = params.get('from') ?? '';
  const toParam = params.get('to') ?? '';
  const timeAll = params.get('time') === TIME_ALL;
  const [defaultRange] = useState(() => presetRange('last7d'));
  const needsDefault = !timeAll && fromParam === '' && toParam === '';
  const from = needsDefault ? defaultRange.from : fromParam;
  const to = needsDefault ? defaultRange.to : toParam;
  const [selected, setSelected] = useState<OperationLog>();

  // 默认「近 7 天」写进地址栏，刷新与分享后原样回填；清空时写 time=all 表示不限时间。
  useEffect(() => {
    if (!needsDefault) return;
    setParams(
      (old) => {
        if (
          old.get('time') === TIME_ALL ||
          (old.get('from') ?? '') !== '' ||
          (old.get('to') ?? '') !== ''
        )
          return old;
        const next = new URLSearchParams(old);
        next.set('from', defaultRange.from);
        next.set('to', defaultRange.to);
        return next;
      },
      { replace: true },
    );
  }, [needsDefault, defaultRange, setParams]);

  const setFilter = useCallback(
    (key: string, value: string) => {
      setParams(
        (old) => {
          const next = new URLSearchParams(old);
          if (value === '') next.delete(key);
          else next.set(key, value);
          next.delete('page');
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  const applyTimeRange = useCallback(
    (next: DateTimeRangeValue) => {
      setParams(
        (old) => {
          const paramsNext = new URLSearchParams(old);
          paramsNext.delete('page');
          if (next.from === '' && next.to === '') {
            paramsNext.delete('from');
            paramsNext.delete('to');
            paramsNext.set('time', TIME_ALL);
          } else {
            if (next.from !== '') paramsNext.set('from', next.from);
            else paramsNext.delete('from');
            if (next.to !== '') paramsNext.set('to', next.to);
            else paramsNext.delete('to');
            paramsNext.delete('time');
          }
          return paramsNext;
        },
        { replace: true },
      );
    },
    [setParams],
  );
  const clearFilters = useCallback(() => {
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        for (const key of ['actorId', 'docType', 'action', 'q', 'from', 'to']) {
          next.delete(key);
        }
        next.delete('page');
        next.set('time', TIME_ALL);
        return next;
      },
      { replace: true },
    );
  }, [setParams]);

  // D-149：刷新后地址栏只剩标识，按标识取一次姓名回显，不再枚举名单。
  const actor = usePersonOption(actorId, optionsView.can);

  const docTypeLabel = useCallback(
    (code: string) => t(`operationLog.docTypes.${code}`, { defaultValue: code }),
    [t],
  );
  const actionLabel = useCallback(
    (code: string) => t(`operationLog.actions.${code}`, { defaultValue: code }),
    [t],
  );
  const docTypeChoices = useMemo<SearchChoice[]>(
    () =>
      (logOptions.data?.docTypes ?? []).map((code) => {
        const label = docTypeLabel(code);
        return { value: code, label, search: `${label} ${code}` };
      }),
    [logOptions.data?.docTypes, docTypeLabel],
  );
  const actionChoices = useMemo<SearchChoice[]>(
    () =>
      (logOptions.data?.actions ?? []).map((code) => {
        const label = actionLabel(code);
        return { value: code, label, search: `${label} ${code}` };
      }),
    [logOptions.data?.actions, actionLabel],
  );

  const docTypeSelectLabels = useMemo<SearchSelectLabels>(
    () => ({
      ariaLabel: t('operationLog.fields.docType'),
      placeholder: t('operationLog.allDocTypes'),
      searchLabel: t('operationLog.searchDocTypes'),
      emptyLabel: t('erp.archiveSelect.empty'),
      loadingLabel: t('erp.archiveSelect.loading'),
      errorLabel: t('erp.archiveSelect.error'),
      retryLabel: t('erp.archiveSelect.retry'),
      clearLabel: t('operationLog.clearDocType'),
    }),
    [t],
  );
  const actionSelectLabels = useMemo<SearchSelectLabels>(
    () => ({
      ariaLabel: t('operationLog.fields.action'),
      placeholder: t('operationLog.allActions'),
      searchLabel: t('operationLog.searchActions'),
      emptyLabel: t('erp.archiveSelect.empty'),
      loadingLabel: t('erp.archiveSelect.loading'),
      errorLabel: t('erp.archiveSelect.error'),
      retryLabel: t('erp.archiveSelect.retry'),
      clearLabel: t('operationLog.clearAction'),
    }),
    [t],
  );

  const order =
    table.sortingState[0]?.desc === false ? 'asc' : 'desc';
  const path = useMemo(() => {
    const query = new URLSearchParams();
    if (actorId !== '') query.set('actorId', actorId);
    if (docType !== '') query.set('docType', docType);
    if (action !== '') query.set('action', action);
    if (q !== '') query.set('q', q);
    if (from !== '') query.set('from', from);
    if (to !== '') query.set('to', to);
    query.set('order', order);
    query.set('page', String(table.paginationState.pageIndex + 1));
    query.set('pageSize', String(table.paginationState.pageSize));
    return `operation-logs/query?${query.toString()}`;
  }, [
    actorId,
    docType,
    action,
    q,
    from,
    to,
    order,
    table.paginationState.pageIndex,
    table.paginationState.pageSize,
  ]);

  const list = useListData<OperationLogPage>(path, { keepPreviousData: true });
  const status = list.error instanceof ApiClientError ? list.error.status : undefined;
  const items = list.data?.items ?? EMPTY_LOGS;
  const filterChips: FilterChip[] = [
    ...(actorId !== ''
      ? [
          {
            id: 'actorId',
            label: actor?.name ?? t('operationLog.changeValues.internalId'),
            remove: () => setFilter('actorId', ''),
          },
        ]
      : []),
    ...(docType !== ''
      ? [
          {
            id: 'docType',
            label: docTypeLabel(docType),
            remove: () => setFilter('docType', ''),
          },
        ]
      : []),
    ...(action !== ''
      ? [
          {
            id: 'action',
            label: actionLabel(action),
            remove: () => setFilter('action', ''),
          },
        ]
      : []),
    ...(from !== '' || to !== ''
      ? [
          {
            id: 'timeRange',
            label: t('erp.list.dateRangeChip', {
              from: from !== '' ? dateTimeSecondsText(from) : '—',
              to: to !== '' ? dateTimeSecondsText(to) : '—',
            }),
            remove: () => applyTimeRange({ from: '', to: '' }),
          },
        ]
      : []),
  ];
  const filtered = filterChips.length > 0 || q !== '';
  const listState = resolveListState(
    {
      data: list.data,
      error: list.error,
      isPending: list.loading && list.data === undefined,
    },
    items.length,
    filtered,
  );

  const openDetail = useCallback((entry: OperationLog) => {
    setSelected(entry);
  }, []);

  const columns = useMemo<ColumnDef<OperationLog>[]>(
    () => [
      {
        id: 'at',
        accessorKey: 'at',
        header: ({ column }) => (
          <DataTableColumnHeader
            column={column}
            title={t('operationLog.fields.at')}
          />
        ),
        cell: ({ row }) => {
          const entry = row.original;
          const timeText = dateTimeSecondsText(entry.at);
          return (
            <Button
              type='button'
              variant='ghost'
              size='sm'
              aria-label={t('operationLog.openDetail', { time: timeText })}
              title={timeText}
              onClick={(event) => {
                event.stopPropagation();
                openDetail(entry);
              }}
              className='h-auto max-w-40 min-w-0 justify-start truncate px-0 py-0 text-left text-sm font-normal whitespace-nowrap tabular-nums underline-offset-2 hover:bg-transparent hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2'
            >
              {timeText}
            </Button>
          );
        },
      },
      {
        id: 'actor',
        accessorFn: (entry) => entry.actor.actorName,
        header: t('operationLog.fields.actor'),
        enableSorting: false,
        cell: ({ row }) => {
          const entry = row.original;
          const actorName = entry.actor.actorName;
          return (
            <span
              className='block max-w-48 min-w-0 truncate whitespace-nowrap'
              title={actorName}
            >
              {actorName}
            </span>
          );
        },
      },
      {
        id: 'docType',
        accessorKey: 'docType',
        header: t('operationLog.fields.docType'),
        enableSorting: false,
        cell: ({ row }) => {
          const label = docTypeLabel(row.original.docType);
          return (
            <StatusBadge
              size='sm'
              tone='neutral'
              className='max-w-40 min-w-0 shrink'
            >
              <span
                className='block min-w-0 truncate whitespace-nowrap'
                title={label}
              >
                {label}
              </span>
            </StatusBadge>
          );
        },
      },
      {
        id: 'docNo',
        accessorKey: 'docNo',
        header: t('operationLog.fields.docNo'),
        enableSorting: false,
        cell: ({ row }) => {
          const docNo = row.original.docNo;
          return (
            <span
              className='block max-w-48 min-w-0 truncate whitespace-nowrap'
              title={docNo ?? undefined}
            >
              {docNo ?? '—'}
            </span>
          );
        },
      },
      {
        id: 'action',
        accessorKey: 'action',
        header: t('operationLog.fields.action'),
        enableSorting: false,
        cell: ({ row }) => {
          const label = actionLabel(row.original.action);
          return (
            <StatusBadge
              size='sm'
              tone='info'
              className='max-w-40 min-w-0 shrink'
            >
              <span
                className='block min-w-0 truncate whitespace-nowrap'
                title={label}
              >
                {label}
              </span>
            </StatusBadge>
          );
        },
      },
      {
        id: 'reasonAndChanges',
        header: t('operationLog.fields.reasonAndChanges'),
        enableSorting: false,
        cell: ({ row }) => {
          const entry = row.original;
          const changes = changeSummaryText(entry.changeSummary, t, locale);
          const summary = [entry.reason, changes].filter(Boolean).join(' · ');
          return summary === '' ? (
            <span className='block min-w-0 truncate whitespace-nowrap text-muted-foreground'>
              —
            </span>
          ) : (
            <span
              className='block max-w-64 min-w-0 truncate whitespace-nowrap'
              title={summary}
            >
              {summary}
            </span>
          );
        },
      },
    ],
    [t, locale, openDetail, docTypeLabel, actionLabel],
  );

  const cardCell = (label: string, value: ReactNode): ReactElement => (
    <span className='flex min-w-0 flex-col gap-0.5'>
      <span className='text-xs leading-4 text-muted-foreground'>{label}</span>
      <span className='min-w-0 break-words text-sm leading-5'>{value}</span>
    </span>
  );

  const getColumnLabel = useCallback(
    (column: { readonly id: string }) => {
      switch (column.id) {
        case 'at':
          return t('operationLog.fields.at');
        case 'actor':
          return t('operationLog.fields.actor');
        case 'docType':
          return t('operationLog.fields.docType');
        case 'docNo':
          return t('operationLog.fields.docNo');
        case 'action':
          return t('operationLog.fields.action');
        case 'reasonAndChanges':
          return t('operationLog.fields.reasonAndChanges');
        default:
          return column.id;
      }
    },
    [t],
  );

  if (status === 403 || status === 404) {
    return (
      <ListPage
        title={t('navigation.operationLogs')}
        description={t('operationLog.description')}
      >
        <p role='alert' className='text-sm text-muted-foreground'>
          {t(status === 403 ? 'operationLog.forbidden' : 'operationLog.notFound')}
        </p>
      </ListPage>
    );
  }

  return (
    <ListPage
      title={t('navigation.operationLogs')}
      description={t('operationLog.description')}
    >
      <div ref={setContainer} className='-mt-2 min-w-0'>
        <DataTable<OperationLog>
          className='gap-2'
        columns={columns}
        data={items}
        getRowId={(row) => row.id}
        manualPagination
        rowCount={list.data?.total ?? 0}
        paginationState={table.paginationState}
        onPaginationChange={table.onPaginationChange}
        manualSorting
        sortingState={table.sortingState}
        onSortingChange={table.onSortingChange}
        sortableColumns={table.sortableColumns}
        loading={list.loading}
        loadingIdentity={path}
        listState={listState}
        onRetry={list.reload}
        onClearFilters={clearFilters}
        filtered={filtered}
        search={
          <ListSearch
            value={q}
            onSearch={(value) => setFilter('q', value)}
            label={t('operationLog.searchPlaceholder')}
          />
        }
        filters={
          <>
            <DataTableFilter label={t('operationLog.fields.actor')}>
              <PersonSelect
                id='operation-log-actor'
                value={actorId}
                onChange={(value) => setFilter('actorId', value)}
                enabled={optionsView.can}
                selected={actor ?? null}
                labels={personSelectLabels(t, t('operationLog.fields.actor'))}
              />
            </DataTableFilter>
            <DataTableFilter label={t('operationLog.fields.docType')}>
              <SearchSelect
                id='operation-log-doc-type'
                value={docType}
                onChange={(value) => setFilter('docType', value)}
                choices={docTypeChoices}
                loading={logOptions.loading}
                loadError={logOptions.error}
                onRetry={logOptions.reload}
                labels={docTypeSelectLabels}
                className='w-full'
              />
            </DataTableFilter>
            <DataTableFilter label={t('operationLog.fields.action')}>
              <SearchSelect
                id='operation-log-action'
                value={action}
                onChange={(value) => setFilter('action', value)}
                choices={actionChoices}
                loading={logOptions.loading}
                loadError={logOptions.error}
                onRetry={logOptions.reload}
                labels={actionSelectLabels}
                className='w-full'
              />
            </DataTableFilter>
            <DataTableFilter label={t('operationLog.fields.timeRange')}>
              <DateTimeRangeField
                from={from}
                to={to}
                onChange={applyTimeRange}
              />
            </DataTableFilter>
          </>
        }
        filterCount={filterChips.length}
        filterPanel={
          filterChips.length > 0 ? (
            <ActiveFilterChips chips={filterChips} onClear={clearFilters} />
          ) : undefined
        }
        actionsColumnId={null}
        showSelectedCount={false}
        pageSizeOptions={PAGE_SIZE_OPTIONS}
        emptyMessage={t('operationLog.empty')}
        getColumnLabel={getColumnLabel}
        onRowClick={(row) => openDetail(row.original)}
        renderCard={(row) => {
          const entry = row.original;
          const changes = changeSummaryText(entry.changeSummary, t, locale);
          const summary = [entry.reason, changes].filter(Boolean).join(' · ');
          return (
            <Button
              type='button'
              variant='outline'
              data-slot='operation-log-card'
              aria-label={t('operationLog.openDetail', {
                time: dateTimeSecondsText(entry.at),
              })}
              onClick={() => openDetail(entry)}
              className='h-auto w-full flex-col items-stretch gap-1 rounded-lg border-border bg-card p-2.5 text-left text-sm font-normal whitespace-normal'
            >
              <span
                data-slot='operation-log-card-fields'
                className='grid min-w-0 w-full grid-cols-2 gap-x-3 gap-y-1.5'
              >
                {cardCell(
                  t('operationLog.fields.at'),
                  <span className='tabular-nums'>
                    {dateTimeSecondsText(entry.at)}
                  </span>,
                )}
                {cardCell(
                  t('operationLog.fields.actor'),
                  <span
                    className='block min-w-0 truncate whitespace-nowrap'
                    title={entry.actor.actorName}
                  >
                    {entry.actor.actorName}
                  </span>,
                )}
                {cardCell(
                  t('operationLog.fields.docType'),
                  docTypeLabel(entry.docType),
                )}
                {cardCell(
                  t('operationLog.fields.docNo'),
                  entry.docNo ?? '—',
                )}
                {cardCell(
                  t('operationLog.fields.action'),
                  actionLabel(entry.action),
                )}
                {cardCell(
                  t('operationLog.fields.reasonAndChanges'),
                  summary === '' ? '—' : summary,
                )}
              </span>
            </Button>
          );
        }}
        />
      </div>
      <LogDetailSheet
        entry={selected}
        open={selected !== undefined}
        narrow={narrow}
        onOpenChange={(open) => {
          if (!open) setSelected(undefined);
        }}
      />
    </ListPage>
  );
}
