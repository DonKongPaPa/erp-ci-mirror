import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { format } from 'date-fns';
import { useMemo, useState, type ReactElement } from 'react';
import { useSearchParams } from 'react-router';
import { DataTable } from '#components/data-table';
import { DataTableFilter } from '#components/data-table/filters';
import { DateField } from '#components/erp/date-field';
import { ItemSearchSelect } from '#components/erp/item-search-select';
import {
  SKELETON_ROW_COUNT,
  skeletonColumns,
  skeletonRows,
} from '#components/erp/list-skeleton';
import {
  ActiveFilterChips,
  ListPage,
  type FilterChip,
} from '#components/erp/list-page';
import { useEntityList } from '#components/erp/list-state';
import { useOptionPage } from '#components/erp/options';
import {
  RecordCardShell,
  RecordCardSkeleton,
} from '#components/erp/record-card';
import { RecordLink } from '#components/record-link';
import { Badge } from '#components/ui/badge';
import { Button } from '#components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';
import { dateTimeText } from '#lib/format';
import {
  PROCESS_DOC_CATEGORIES,
  PROCESS_DOC_CATEGORY_LABELS,
  PROCESS_DOC_CHANGES_PATH,
  PROCESS_DOC_RESOURCE,
  type PersonRef,
  type ProcessDocCategory,
  type ProcessDocumentChangeView,
} from '#lib/process-documents';

/** 时间筛选用固定档或自定义区间换成服务端的 from/to（按变更时刻）；不引入原生日期输入。 */
const DAY_MS = 86_400_000;
const PERIODS = [
  { value: '', key: 'processDocChanges.periods.all', days: 0 },
  { value: '7d', key: 'processDocChanges.periods.days7', days: 7 },
  { value: '30d', key: 'processDocChanges.periods.days30', days: 30 },
  { value: '90d', key: 'processDocChanges.periods.days90', days: 90 },
  // 自定义不参与按天数反推（-1 永不命中）：from/to 对不上任何档位时显示它。
  { value: 'custom', key: 'processDocChanges.periods.custom', days: -1 },
] as const;

const SELECT_CONTENT_CLASS =
  'w-auto max-w-[min(var(--container-sm),var(--available-width))] min-w-(--anchor-width) [&_[data-slot=select-item]>:first-child]:whitespace-normal';

/** 地址栏里的时刻换回本地日历日期，给自定义区间的两个日期框回显。 */
function dayOf(iso: string | undefined): string {
  if (!iso) return '';
  const day = new Date(iso);
  return Number.isNaN(day.getTime()) ? '' : format(day, 'yyyy-MM-dd');
}

/** 人员快照只有标识与姓名；邮箱、手机、部门服务端就不回，页面也不尝试补。 */
function PersonText({ person }: { readonly person: PersonRef }): ReactElement {
  return (
    <span className='min-w-0 whitespace-nowrap'>
      <span>{person.name}</span> <span className='text-muted-foreground'>{person.userId}</span>
    </span>
  );
}

/**
 * 给工艺与计划看的近期变更（只读）：物料、分类与变更时刻筛选；列表直接按 GET
 * /process-documents/changes 的回包列渲染，排序由服务端按时刻倒序完成。
 */
export default function ProcessDocumentChangesPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  // from/to 必须一次写进地址栏：两次 setFilter 会让第二次读到同一份旧 params，丢掉第一个键。
  const [, setUrlParams] = useSearchParams();
  const view = useCan({ resource: PROCESS_DOC_RESOURCE, action: 'view' });
  const list = useEntityList<ProcessDocumentChangeView>({
    path: PROCESS_DOC_CHANGES_PATH,
    filterKeys: ['itemId', 'category', 'from', 'to'],
    searchable: false,
    enabled: view.can,
    pending: view.isPending,
  });
  const itemOptions = useOptionPage<{
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly unit?: string;
  }>('items/options', Boolean(list.filters.itemId) && view.can);
  const columns = useMemo<ColumnDef<ProcessDocumentChangeView>[]>(
    () => [
      {
        id: 'item',
        header: t('processDocChanges.columns.item'),
        cell: ({ row }) => {
          const item = row.original.item;
          const label = `${item.code} ${item.name}`;
          return (
            <RecordLink to={`/items/${encodeURIComponent(item.itemId)}?tab=processDocs`}>
              {label}
            </RecordLink>
          );
        },
      },
      {
        id: 'docKey',
        header: t('processDocChanges.columns.docKey'),
        cell: ({ row }) => (
          <span className='min-w-0 break-words text-sm'>{row.original.docKey}</span>
        ),
      },
      {
        id: 'category',
        header: t('processDocChanges.columns.category'),
        cell: ({ row }) => (
          <Badge variant='secondary' className='whitespace-nowrap'>
            {t(PROCESS_DOC_CATEGORY_LABELS[row.original.category])}
          </Badge>
        ),
      },
      {
        id: 'name',
        header: t('processDocChanges.columns.name'),
        cell: ({ row }) => (
          <span className='min-w-0 break-words text-sm'>{row.original.name}</span>
        ),
      },
      {
        id: 'reason',
        header: t('processDocChanges.columns.reason'),
        cell: ({ row }) => (
          <span className='min-w-0 break-words text-sm'>{row.original.reason}</span>
        ),
      },
      {
        id: 'version',
        header: t('processDocChanges.columns.version'),
        cell: ({ row }) => (
          <Badge variant='secondary' className='whitespace-nowrap tabular-nums'>
            v{row.original.version}
          </Badge>
        ),
      },
      {
        id: 'createdAt',
        header: t('processDocChanges.columns.createdAt'),
        cell: ({ row }) => (
          <span className='whitespace-nowrap tabular-nums'>
            {dateTimeText(row.original.createdAt, locale)}
          </span>
        ),
      },
      {
        id: 'recipients',
        header: t('processDocChanges.columns.recipients'),
        cell: ({ row }) => (
          <span className='min-w-0 break-words text-sm'>
            {row.original.recipients.length === 0
              ? t('processDocChanges.noRecipients')
              : row.original.recipients.map((person, index) => (
                  <span key={person.userId}>
                    {index > 0 ? ', ' : null}
                    <PersonText person={person} />
                  </span>
                ))}
          </span>
        ),
      },
      {
        id: 'uploader',
        header: t('processDocChanges.columns.uploader'),
        cell: ({ row }) => <PersonText person={row.original.uploader} />,
      },
    ],
    [t, locale],
  );

  // 地址栏里存 from/to，档位由两者之差反推；刷新后仍能显示用户选过的档；
  // 对不上任何档位的区间（含只写了起或止的中间态）显示「自定义」。
  const periodValue = useMemo(() => {
    const from = list.filters.from;
    const to = list.filters.to;
    if (!from || !to) return from || to ? 'custom' : '';
    const days = Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
    return PERIODS.find((period) => period.days === days)?.value ?? 'custom';
  }, [list.filters.from, list.filters.to]);

  const [customOpen, setCustomOpen] = useState(false);
  const customRange = customOpen || periodValue === 'custom';

  const setPeriod = (value: string | null): void => {
    if (value === 'custom') {
      setCustomOpen(true);
      return;
    }
    setCustomOpen(false);
    setUrlParams(
      (old) => {
        const next = new URLSearchParams(old);
        next.delete('page');
        const period = PERIODS.find((entry) => entry.value === value);
        if (period === undefined || period.days === 0) {
          next.delete('from');
          next.delete('to');
        } else {
          const now = Date.now();
          next.set('from', new Date(now - period.days * DAY_MS).toISOString());
          next.set('to', new Date(now).toISOString());
        }
        return next;
      },
      { replace: true },
    );
  };

  // 自定义区间：起止各一个日期框，直接写地址栏的 from/to。服务端把它俩当独立的
  // 边界（>= 与 <= 各自生效），所以只写了起或止的中间态也照发；from 落在当天的
  // 本地零点、to 落在当天的本地末尾，回显时换回本地日历日期。
  const fromDate = dayOf(list.filters.from);
  const toDate = dayOf(list.filters.to);
  const setRange = (from: string, to: string): void => {
    setUrlParams(
      (old) => {
        const next = new URLSearchParams(old);
        next.delete('page');
        const fromDay = from ? new Date(`${from}T00:00:00`) : undefined;
        const toDay = to ? new Date(`${to}T23:59:59.999`) : undefined;
        if (fromDay !== undefined && !Number.isNaN(fromDay.getTime())) {
          next.set('from', fromDay.toISOString());
        } else {
          next.delete('from');
        }
        if (toDay !== undefined && !Number.isNaN(toDay.getTime())) {
          next.set('to', toDay.toISOString());
        } else {
          next.delete('to');
        }
        return next;
      },
      { replace: true },
    );
  };

  const categoryItems = [
    { value: '', label: t('erp.list.all') },
    ...PROCESS_DOC_CATEGORIES.map((category) => ({
      value: category,
      label: t(PROCESS_DOC_CATEGORY_LABELS[category]),
    })),
  ];
  const filters = (
    <>
      <DataTableFilter label={t('processDocChanges.filters.item')}>
        <ItemSearchSelect
          value={list.filters.itemId ?? ''}
          onChange={(next) => list.setFilter('itemId', next)}
          labels={{
            ariaLabel: t('processDocChanges.filters.item'),
            placeholder: t('processDocChanges.filters.itemPlaceholder'),
            searchLabel: t('processDocChanges.filters.itemSearch'),
            emptyLabel: t('processDocChanges.filters.itemEmpty'),
            loadingLabel: t('processDocChanges.filters.itemLoading'),
            errorLabel: t('processDocChanges.filters.itemError'),
            retryLabel: t('processDocChanges.filters.itemRetry'),
            clearLabel: t('processDocChanges.filters.itemClear'),
          }}
        />
      </DataTableFilter>
      <DataTableFilter label={t('processDocChanges.filters.category')}>
        <Select
          items={categoryItems}
          value={list.filters.category ?? ''}
          onValueChange={(next) => list.setFilter('category', String(next))}
        >
          <SelectTrigger
            aria-label={t('processDocChanges.filters.category')}
            className='w-full'
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={SELECT_CONTENT_CLASS}>
            {categoryItems.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </DataTableFilter>
      <DataTableFilter label={t('processDocChanges.filters.period')}>
        <Select
          items={PERIODS.map((period) => ({
            value: period.value,
            label: t(period.key),
          }))}
          value={customRange ? 'custom' : periodValue}
          onValueChange={setPeriod}
        >
          <SelectTrigger
            aria-label={t('processDocChanges.filters.period')}
            className='w-full'
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={SELECT_CONTENT_CLASS}>
            {PERIODS.map((period) => (
              <SelectItem key={period.value} value={period.value}>
                {t(period.key)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </DataTableFilter>
      {customRange ? (
        <DataTableFilter label={t('processDocChanges.filters.range')}>
          <div className='flex flex-wrap items-center gap-2'>
            <DateField
              ariaLabel={t('processDocChanges.filters.from')}
              testId='changes-range-from'
              value={fromDate}
              max={toDate || undefined}
              className='w-36'
              onChange={(next) => setRange(next, toDate)}
            />
            <span aria-hidden='true' className='text-muted-foreground'>
              –
            </span>
            <DateField
              ariaLabel={t('processDocChanges.filters.to')}
              testId='changes-range-to'
              value={toDate}
              min={fromDate || undefined}
              className='w-36'
              onChange={(next) => setRange(fromDate, next)}
            />
            <Button
              type='button'
              variant='ghost'
              size='sm'
              onClick={() => {
                setCustomOpen(false);
                setRange('', '');
              }}
            >
              {t('processDocChanges.filters.clearRange')}
            </Button>
          </div>
        </DataTableFilter>
      ) : null}
    </>
  );

  const itemLabel = (id: string): string => {
    const found = itemOptions.items?.find((item) => item.id === id);
    return found
      ? `${found.code} ${found.name}${found.unit ? ` ${found.unit}` : ''}`.trim()
      : id;
  };
  const category = list.filters.category ?? '';
  const categoryLabel = (PROCESS_DOC_CATEGORIES as readonly string[]).includes(
    category,
  )
    ? t(PROCESS_DOC_CATEGORY_LABELS[category as ProcessDocCategory])
    : category;
  const filterChips: FilterChip[] = [
    ...(list.filters.itemId
      ? [
          {
            id: 'item',
            label: itemLabel(list.filters.itemId),
            remove: () => list.setFilter('itemId', ''),
          },
        ]
      : []),
    ...(category
      ? [
          {
            id: 'category',
            label: categoryLabel,
            remove: () => list.setFilter('category', ''),
          },
        ]
      : []),
    ...(fromDate || toDate
      ? [
          {
            id: 'date',
            label:
              fromDate && toDate
                ? t('erp.list.dateRangeChip', {
                    from: fromDate,
                    to: toDate,
                  })
                : fromDate
                  ? t('erp.list.dateFromChip', { from: fromDate })
                  : t('erp.list.dateToChip', { to: toDate }),
            remove: () => {
              setCustomOpen(false);
              setRange('', '');
            },
          },
        ]
      : []),
  ];
  const skeleton = list.skeleton;
  return (
    <ListPage
      title={t('processDocChanges.title')}
      description={t('processDocChanges.description')}
    >
      <DataTable<ProcessDocumentChangeView>
        rowLink={(row) => (skeleton ? undefined : `/items/${encodeURIComponent(row.original.item.itemId)}?tab=processDocs`)}
        columns={
          skeleton
            ? skeletonColumns(columns, (row) => t('erp.list.loadingRow', { row }), false)
            : columns
        }
        data={skeleton ? skeletonRows<ProcessDocumentChangeView>(SKELETON_ROW_COUNT) : list.rows}
        getRowId={(row, index) => (skeleton ? `skeleton-${index}` : row.id)}
        manualPagination
        rowCount={list.total}
        paginationState={list.paginationState}
        onPaginationChange={list.onPaginationChange}
        pageSizeOptions={list.pageSizeOptions}
        loading={list.loading}
        loadingIdentity={list.requestPath}
        listState={skeleton ? undefined : list.listState}
        onRetry={list.reload}
        onClearFilters={list.clearFilters}
        filtered={list.filtered}
        filters={filters}
        filterCount={filterChips.length}
        filterPanel={
          filterChips.length > 0 ? (
            <ActiveFilterChips
              chips={filterChips}
              onClear={() => {
                setCustomOpen(false);
                list.clearFilters();
              }}
            />
          ) : undefined
        }
        pagination={!skeleton}
        showSelectedCount={false}
        emptyMessage={t('processDocChanges.empty')}
        renderCard={(row) => {
          if (skeleton) return <RecordCardSkeleton />;
          const item = row.original.item;
          return (
            <RecordCardShell
              to={`/items/${encodeURIComponent(item.itemId)}?tab=processDocs`}
              className='flex flex-col gap-1 rounded-lg border border-border bg-card p-4 text-sm'
            >
              <RecordLink to={`/items/${encodeURIComponent(item.itemId)}?tab=processDocs`}>
                {item.code} {item.name}
              </RecordLink>
              <span className='min-w-0 break-words'>{row.original.reason}</span>
              <span className='text-xs text-muted-foreground'>
                {row.original.docKey} · {row.original.name} · v{row.original.version} ·{' '}
                {dateTimeText(row.original.createdAt, locale)}
              </span>
              <span className='min-w-0 break-words text-xs text-muted-foreground'>
                {row.original.recipients.length === 0
                  ? t('processDocChanges.noRecipients')
                  : row.original.recipients.map((person) => person.name).join(', ')}
              </span>
            </RecordCardShell>
          );
        }}
      />
    </ListPage>
  );
}
