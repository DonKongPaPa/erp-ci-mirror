import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import { PlusIcon } from 'lucide-react';
import { useMemo, useState, type ReactElement } from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { DataTable } from '#components/data-table';
import { VoidReasonDialog } from '#components/erp/void-reason-dialog';
import {
  FilterRow,
  FilterToggle,
  ListPage,
  ResultCount,
  SelectFilter,
} from '#components/erp/list-page';
import {
  SKELETON_ROW_COUNT,
  skeletonColumns,
  skeletonRows,
} from '#components/erp/list-skeleton';
import { useEntityList } from '#components/erp/list-state';
import { RecordCardShell } from '#components/erp/record-card';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';
import { Button } from '#components/ui/button';
import { Skeleton } from '#components/ui/skeleton';

import { DateFilter } from '../orders/fields.js';
import {
  MaterialShortagesClient,
  type ShortageStatus,
  type ShortageSummary,
} from './client.js';
import { ShortageStatusBadge } from './fields.js';
import {
  MATERIAL_SHORTAGES_LIST_KEYS,
  MATERIAL_SHORTAGES_RESOURCE,
} from './page-id.js';
import { ruleText as ruleTextOf } from './rules.js';

const STATUSES = ['draft', 'converted', 'void'] as const;

/** 列表主操作与空态入口：同一颗按钮，常规高度、图标在文字左边、焦点可见。 */
function NewShortageLink({ label }: { readonly label: string }): ReactElement {
  return (
    <Button
      nativeButton={false}
      render={<Link to='/material-shortages/new' />}
      className='focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
    >
      <PlusIcon data-icon='inline-start' aria-hidden='true' />
      {label}
    </Button>
  );
}

/**
 * 缺料查询列表：筛选只用端点支持的 status / from / to。
 * 每一行按会话实际持有的业务动作显隐，没有 view 时不发请求、不画入口。
 */
export default function ShortagesPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const location = useLocation();
  const client = useMemo(() => new MaterialShortagesClient(api), [api]);
  const view = useCan({ resource: MATERIAL_SHORTAGES_RESOURCE, action: 'view' });
  const create = useCan({
    resource: MATERIAL_SHORTAGES_RESOURCE,
    action: 'create',
  });
  const voiding = useCan({
    resource: MATERIAL_SHORTAGES_RESOURCE,
    action: 'void',
  });
  const list = useEntityList<ShortageSummary>({
    path: 'material-shortages',
    filterKeys: ['status', 'from', 'to'],
    searchable: false,
    enabled: view.can,
    pending: view.isPending,
  });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [voidTarget, setVoidTarget] = useState<ShortageSummary>();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();

  const runVoid = async (row: ShortageSummary, reason: string): Promise<void> => {
    setBusy(true);
    setActionError(undefined);
    try {
      await client.void(row.id, reason);
      toaster.show({
        type: 'success',
        title: t('materialShortages.toasts.voided', { name: row.docNo }),
      });
      setVoidTarget(undefined);
      list.reload();
    } catch (cause) {
      setVoidTarget(undefined);
      setActionError(ruleTextOf(cause, t));
      list.reload();
    } finally {
      setBusy(false);
    }
  };

  const columns = useMemo<ColumnDef<ShortageSummary>[]>(() => {
    const to = (row: ShortageSummary) => ({
      pathname: `/material-shortages/${encodeURIComponent(row.id)}`,
      search: location.search,
    });
    const actions: ColumnDef<ShortageSummary> = {
      id: 'actions',
      header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
      cell: ({ row }: CellContext<ShortageSummary, unknown>) => (
        <RowActions
          label={t('materialShortages.actionsFor', { name: row.original.docNo })}
          actions={[
            voiding.can &&
              row.original.status !== 'void' && {
                key: 'void',
                label: t('materialShortages.actions.void'),
                destructive: true,
                disabled: busy,
                onClick: () => setVoidTarget(row.original),
              },
          ]}
        />
      ),
    };
    return [
      {
        id: 'docNo',
        header: t('materialShortages.columns.docNo'),
        cell: ({ row }) => (
          <RecordLink to={to(row.original)}>{row.original.docNo}</RecordLink>
        ),
      },
      {
        id: 'queryDate',
        header: t('materialShortages.columns.queryDate'),
        cell: ({ row }) => (
          <span className='tabular-nums'>{row.original.queryDate}</span>
        ),
      },
      {
        id: 'status',
        header: t('erp.fields.status'),
        cell: ({ row }) => (
          <ShortageStatusBadge status={row.original.status} />
        ),
      },
      {
        // 服务端摘要没有建单人姓名，页面不展开账号 id 或人员联系方式。
        id: 'creator',
        header: t('materialShortages.columns.creator'),
        cell: () => <span>{t('materialShortages.notProvided')}</span>,
      },
      ...(voiding.can ? [actions] : []),
    ];
  }, [t, location.search, voiding.can, busy]);

  const statusOptions = useMemo(
    () =>
      STATUSES.map((status: ShortageStatus) => ({
        value: status,
        label: t(`materialShortages.status.${status}`),
      })),
    [t],
  );
  const applied = Object.values(list.filters).filter(Boolean).length;
  const skeleton = list.skeleton;
  return (
    <ListPage
      title={t('materialShortages.title')}
      description={t('materialShortages.description')}
      actions={
        create.can ? (
          <NewShortageLink label={t('materialShortages.actions.new')} />
        ) : undefined
      }
    >
      <DataTable<ShortageSummary>
        rowLink={(row) => (skeleton ? undefined : `/material-shortages/${encodeURIComponent(row.original.id)}${location.search}`)}
        columns={
          skeleton
            ? skeletonColumns(columns, (row) => t('erp.list.loadingRow', { row }), voiding.can)
            : columns
        }
        data={skeleton ? skeletonRows<ShortageSummary>(SKELETON_ROW_COUNT) : list.rows}
        getRowId={(row, index) => (skeleton ? `skeleton-${index}` : row.id)}
        manualPagination
        rowCount={list.total}
        paginationState={list.paginationState}
        onPaginationChange={list.onPaginationChange}
        pageSizeOptions={list.pageSizeOptions}
        pageSize={20}
        sortableColumns={list.sortableColumns}
        loading={list.loading}
        loadingIdentity={list.requestPath}
        listState={skeleton ? undefined : list.listState}
        onRetry={list.reload}
        onClearFilters={list.clearFilters}
        filtered={list.filtered}
        pagination={!skeleton}
        showSelectedCount={false}
        emptyMessage={t('materialShortages.empty')}
        emptyAction={
          create.can ? (
            <NewShortageLink label={t('materialShortages.actions.new')} />
          ) : undefined
        }
        getColumnLabel={(column) => {
          const header = column.columnDef.header;
          return typeof header === 'string' ? header : column.id;
        }}
        renderCard={
          skeleton
            ? () => (
                <div className='flex flex-col gap-3 rounded-lg border border-border bg-card p-4'>
                  <Skeleton className='h-5 w-2/5' />
                  <Skeleton className='h-4 w-3/5' />
                  <Skeleton className='h-4 w-1/3' />
                </div>
              )
            : (row, card) => (
                <RecordCardShell
                  to={{
                    pathname: `/material-shortages/${encodeURIComponent(row.original.id)}`,
                    search: location.search,
                  }}
                  className='flex flex-col gap-2 rounded-lg border border-border bg-card p-4 text-sm'
                >
                  <div className='flex items-start justify-between gap-2'>
                    <RecordLink
                      to={{
                        pathname: `/material-shortages/${encodeURIComponent(row.original.id)}`,
                        search: location.search,
                      }}
                    >
                      {row.original.docNo}
                    </RecordLink>
                    {card.actions}
                  </div>
                  <p className='text-muted-foreground tabular-nums'>
                    {row.original.queryDate}
                  </p>
                  <div className='flex flex-wrap items-center gap-2'>
                    <ShortageStatusBadge status={row.original.status} />
                    <span className='text-muted-foreground'>
                      {t('materialShortages.columns.creator')}:
                      {t('materialShortages.notProvided')}
                    </span>
                  </div>
                </RecordCardShell>
              )
        }
        toolbar={() => (
          <>
            <FilterToggle
              expanded={filtersOpen}
              applied={applied}
              onClick={() => setFiltersOpen((open) => !open)}
            />
            <ResultCount count={list.total} />
          </>
        )}
        filterPanel={
          filtersOpen ? (
            <FilterRow>
              <SelectFilter
                label={t('materialShortages.filters.status')}
                value={list.filters.status ?? ''}
                options={statusOptions}
                onChange={(value) => list.setFilter('status', value)}
              />
              <DateFilter
                label={t('materialShortages.filters.from')}
                value={list.filters.from ?? ''}
                onChange={(iso) => list.setFilter('from', iso)}
              />
              <DateFilter
                label={t('materialShortages.filters.to')}
                value={list.filters.to ?? ''}
                end
                onChange={(iso) => list.setFilter('to', iso)}
              />
            </FilterRow>
          ) : undefined
        }
      />
      {actionError ? (
        <p role='alert' className='text-sm text-destructive'>
          {actionError}
        </p>
      ) : null}
      <VoidReasonDialog
        open={voidTarget !== undefined}
        summary={voidTarget?.docNo ?? ''}
        error={actionError ? <span role='alert'>{actionError}</span> : undefined}
        busy={busy}
        onCancel={() => setVoidTarget(undefined)}
        onConfirm={(reason) => {
          if (voidTarget) void runVoid(voidTarget, reason);
        }}
      />
      <Outlet />
    </ListPage>
  );
}

export { MATERIAL_SHORTAGES_LIST_KEYS };
