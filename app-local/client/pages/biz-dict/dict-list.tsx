import { useApiClient, useToaster } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';

import { DataTable, DataTableFilter } from '#components/data-table';
import { ConfirmDialog } from '#components/erp/confirm';
import { ActiveBadge } from '#components/erp/detail';
import {
  ActiveFilterChips,
  IncludeInactiveFilter,
  ListSearch,
  type FilterChip,
} from '#components/erp/list-page';
import {
  SKELETON_ROW_COUNT,
  skeletonColumns,
  skeletonRows,
} from '#components/erp/list-skeleton';
import { useEntityList } from '#components/erp/list-state';
import { errorText } from '#components/erp/messages';
import { RecordCard, RecordCardSkeleton } from '#components/erp/record-card';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';
import { StatusBadge } from '#components/status-badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';

import { BizDictClient, isLockedDictType, type Entry } from './client.js';
import { usesProjectFields, usesRate } from './model.js';
import type { DictListAccess } from './page-id.js';

const DASH = <span className='text-muted-foreground'>—</span>;
const ALL = '__all__';
const SELECT_CONTENT_CLASS =
  'w-auto max-w-[min(var(--container-sm),var(--available-width))] min-w-(--anchor-width) [&_[data-slot=select-item]>:first-child]:whitespace-normal';

/**
 * 整版重做：所有分组的取值混在一张表里，分组是工具栏里的下拉筛选，不是页签。
 * 每条都带「所属分组」列；选中分组时才出现税率/项目这两组专属列与行内排序。
 * 没有删除；停用先过确认框，端点只回在用/停用状态由工具栏的「含已停用」控制。
 */
export function DictList({
  types,
  canManage,
  pending,
}: DictListAccess): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new BizDictClient(api), [api]);
  const list = useEntityList<Entry>({
    path: 'biz-dict/entries',
    filterKeys: ['dictType'],
    searchable: true,
    // 字典端点不传 status 时只回在用；勾上「含已停用」要显式要全部。
    inactiveParam: 'status-all',
    pending,
  });
  const filterType = list.filters.dictType ?? '';
  const labels = useMemo(
    () => new Map(types.map((item) => [item.dictType, item.label] as const)),
    [types],
  );
  const labelOf = useCallback(
    (dictType: string): string => labels.get(dictType) ?? dictType,
    [labels],
  );
  const detailLink = (entry: Entry): string =>
    `/biz-dict/${encodeURIComponent(entry.id)}/edit?dictType=${encodeURIComponent(entry.dictType)}`;

  const [stopping, setStopping] = useState<Entry>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const run = async (entry: Entry, status: 'active' | 'inactive') => {
    setBusy(true);
    setError(undefined);
    try {
      await client.update(entry.id, { status });
      toaster.show({
        type: 'success',
        title:
          status === 'inactive'
            ? t('bizDict.deactivatedToast', { name: entry.name })
            : t('bizDict.activatedToast', { name: entry.name }),
      });
      setStopping(undefined);
      list.reload();
    } catch (next) {
      const text = errorText(next, t);
      if (status === 'inactive') setError(text);
      else toaster.show({ type: 'error', title: text });
    } finally {
      setBusy(false);
    }
  };
  // 列定义要稳：重新取数时操作格不能被卸下重装，所以经 ref 拿最新的一组动作。
  const runRef = useRef(run);
  useEffect(() => {
    runRef.current = run;
  });

  const reorder = async (from: number, to: number) => {
    if (filterType === '' || to < 0 || to >= list.rows.length) return;
    const ids = list.rows.map((row) => row.id);
    const [moved] = ids.splice(from, 1);
    if (moved === undefined) return;
    ids.splice(to, 0, moved);
    try {
      await client.reorder(filterType, ids);
      list.reload();
    } catch (next) {
      toaster.show({ type: 'error', title: errorText(next, t) });
    }
  };
  const reorderRef = useRef(reorder);
  useEffect(() => {
    reorderRef.current = reorder;
  });

  const columns = useMemo<ColumnDef<Entry>[]>(() => {
    const actions: ColumnDef<Entry> = {
      id: 'actions',
      header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
      cell: ({ row, table }: CellContext<Entry, unknown>) => {
        const entry = row.original;
        // RS-SET-007：锁类型的条目不可改名、不可停用；不出任何行操作，直达编辑地址也由编辑页拦。
        if (isLockedDictType(entry.dictType)) return null;
        const index = table.getRowModel().rows.findIndex(
          (candidate) => candidate.id === row.id,
        );
        return (
          <RowActions
            label={t('erp.fields.actionsFor', { name: entry.name })}
            actions={[
              {
                key: 'edit',
                label: t('erp.actions.edit'),
                render: (
                  <RecordLink to={detailLink(entry)} state={{ entry }} />
                ),
              },
              // 排序是「一组之内」的次序，混列时没有意义，不提供。
              ...(filterType === ''
                ? []
                : [
                    {
                      key: 'moveUp',
                      label: t('bizDict.actions.moveUp'),
                      disabled: index <= 0,
                      onClick: () => void reorderRef.current(index, index - 1),
                    },
                    {
                      key: 'moveDown',
                      label: t('bizDict.actions.moveDown'),
                      disabled: index < 0 || index >= list.rows.length - 1,
                      onClick: () => void reorderRef.current(index, index + 1),
                    },
                  ]),
              entry.status === 'active'
                ? {
                    key: 'deactivate',
                    label: t('erp.actions.deactivate'),
                    destructive: true,
                    onClick: () => setStopping(entry),
                  }
                : {
                    key: 'activate',
                    label: t('erp.actions.activate'),
                    onClick: () => void runRef.current(entry, 'active'),
                  },
            ]}
          />
        );
      },
    };
    return [
      {
        id: 'name',
        header: t('erp.fields.name'),
        cell: ({ row }) =>
          isLockedDictType(row.original.dictType) ? (
            <span>{row.original.name}</span>
          ) : (
            <RecordLink to={detailLink(row.original)} state={{ entry: row.original }}>
              {row.original.name}
            </RecordLink>
          ),
      },
      {
        id: 'code',
        header: t('erp.fields.code'),
        cell: ({ row }) => (
          <span className='font-medium tabular-nums'>{row.original.code}</span>
        ),
      },
      {
        id: 'group',
        header: t('bizDict.fields.group'),
        cell: ({ row }) => (
          <StatusBadge size='sm' tone='info'>
            <span className='truncate'>{labelOf(row.original.dictType)}</span>
          </StatusBadge>
        ),
      },
      ...(filterType !== '' && usesRate(filterType)
        ? [
            {
              id: 'rate',
              header: t('bizDict.fields.rate'),
              cell: ({ row }: CellContext<Entry, unknown>) =>
                row.original.rate === null ? DASH : row.original.rate,
            },
          ]
        : []),
      ...(filterType !== '' && usesProjectFields(filterType)
        ? [
            {
              id: 'period',
              header: t('bizDict.fields.startDate'),
              cell: ({ row }: CellContext<Entry, unknown>) =>
                row.original.startDate === null && row.original.endDate === null
                  ? DASH
                  : `${row.original.startDate ?? '—'} – ${row.original.endDate ?? '—'}`,
            },
          ]
        : []),
      {
        id: 'status',
        header: t('erp.fields.status'),
        cell: ({ row }) => (
          <ActiveBadge active={row.original.status === 'active'} />
        ),
      },
      ...(canManage ? [actions] : []),
    ];
  }, [t, filterType, canManage, list.rows.length, labelOf]);

  // 宽表只在自己的容器里滚；滚得下时给一行提示，不让它静默「出血」（frontend.md 12）。
  const tableHostRef = useRef<HTMLDivElement>(null);
  const [scrollable, setScrollable] = useState(false);
  useEffect(() => {
    const host = tableHostRef.current;
    if (host === null) return;
    const measure = (): void => {
      const table = host.querySelector('table');
      setScrollable(Boolean(table && table.scrollWidth > host.clientWidth));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [list.requestPath, list.rows, columns]);

  const skeleton = list.skeleton;
  const filterChips: FilterChip[] = [
    ...(filterType
      ? [
          {
            id: 'dictType',
            label: labelOf(filterType),
            remove: () => list.setFilter('dictType', ''),
          },
        ]
      : []),
    ...(list.includeInactive
      ? [
          {
            id: 'includeInactive',
            label: t('erp.list.includeInactive'),
            remove: () => list.setIncludeInactive(false),
          },
        ]
      : []),
  ];
  return (
    <>
      <div ref={tableHostRef}>
        <DataTable<Entry>
          rowLink={(row) => (skeleton ? undefined : detailLink(row.original))}
          className='[&>div.overflow-hidden]:overflow-x-auto'
          columns={
            skeleton
              ? skeletonColumns(
                  columns,
                  (row) => t('erp.list.loadingRow', { row }),
                  canManage,
                )
              : columns
          }
          data={skeleton ? skeletonRows<Entry>(SKELETON_ROW_COUNT) : list.rows}
          getRowId={(row, index) =>
            skeleton ? `skeleton-${index}` : row.id
          }
          manualPagination
          rowCount={list.total}
          paginationState={list.paginationState}
          onPaginationChange={list.onPaginationChange}
          pageSizeOptions={list.pageSizeOptions}
          pageSize={20}
          loading={list.loading}
          loadingIdentity={list.requestPath}
          listState={skeleton ? undefined : list.listState}
          onRetry={list.reload}
          onClearFilters={list.clearable ? list.clearFilters : undefined}
          filtered={list.filtered}
          pagination={!skeleton}
          showSelectedCount={false}
          emptyMessage={t('bizDict.empty')}
          renderCard={(row, card) =>
            skeleton ? (
              <RecordCardSkeleton />
            ) : (
              <RecordCard
                to={detailLink(row.original)}
                title={row.original.name}
                status={
                  <ActiveBadge active={row.original.status === 'active'} />
                }
                fields={[
                  {
                    label: t('erp.fields.code'),
                    value: row.original.code,
                  },
                  {
                    label: t('bizDict.fields.group'),
                    value: labelOf(row.original.dictType),
                  },
                  ...(usesRate(row.original.dictType)
                    ? [
                        {
                          label: t('bizDict.fields.rate'),
                          value:
                            row.original.rate === null
                              ? DASH
                              : row.original.rate,
                        },
                      ]
                    : usesProjectFields(row.original.dictType)
                      ? [
                          {
                            label: t('bizDict.fields.startDate'),
                            value:
                              row.original.startDate === null &&
                              row.original.endDate === null
                                ? DASH
                                : `${row.original.startDate ?? '—'} – ${row.original.endDate ?? '—'}`,
                          },
                        ]
                      : []),
                ]}
                actions={card.actions}
              />
            )
          }
          search={
            <ListSearch
              value={list.q}
              onSearch={list.setSearch}
              label={t('bizDict.searchLabel')}
            />
          }
          filters={
            <DataTableFilter label={t('bizDict.fields.group')}>
              <Select
                items={[
                  { value: ALL, label: t('erp.list.all') },
                  ...types.map((item) => ({
                    value: item.dictType,
                    label: item.label,
                  })),
                ]}
                value={filterType || ALL}
                onValueChange={(next) =>
                  list.setFilter('dictType', String(next) === ALL ? '' : String(next))
                }
              >
                <SelectTrigger
                  className='w-full'
                  aria-label={t('bizDict.fields.group')}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className={SELECT_CONTENT_CLASS}>
                  <SelectItem value={ALL}>{t('erp.list.all')}</SelectItem>
                  {types.map((item) => (
                    <SelectItem key={item.dictType} value={item.dictType}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </DataTableFilter>
          }
          filterCount={filterChips.length}
          filterPanel={
            filterChips.length > 0 ? (
              <ActiveFilterChips
                chips={filterChips}
                onClear={list.clearFilters}
              />
            ) : undefined
          }
          toolbar={() => (
            <IncludeInactiveFilter
              checked={list.includeInactive}
              onCheckedChange={list.setIncludeInactive}
            />
          )}
        />
        {scrollable ? (
          <p
            data-testid='biz-dict-scroll-hint'
            role='note'
            className='mt-2 text-xs text-muted-foreground'
          >
            {t('bizDict.scrollHint')}
          </p>
        ) : null}
      </div>
      <ConfirmDialog
        open={stopping !== undefined}
        title={t('bizDict.actions.deactivateTitle', {
          name: stopping?.name ?? '',
        })}
        description={t('bizDict.actions.deactivateDescription')}
        confirmLabel={t('erp.actions.deactivate')}
        error={error ? <span role='alert'>{error}</span> : undefined}
        busy={busy}
        onCancel={() => setStopping(undefined)}
        onConfirm={() => {
          if (stopping) void runRef.current(stopping, 'inactive');
        }}
      />
    </>
  );
}
