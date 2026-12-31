import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, useState, type ReactElement } from 'react';
import { Outlet, useLocation } from 'react-router';

import { DataTable } from '#components/data-table';
import {
  FilterRow,
  FilterToggle,
  ListPage,
  NewButton,
  ResultCount,
  SelectFilter,
} from '#components/erp/list-page';
import {
  SKELETON_ROW_COUNT,
  skeletonColumns,
  skeletonRows,
} from '#components/erp/list-skeleton';
import { useEntityList } from '#components/erp/list-state';
import { RecordLink } from '#components/record-link';
import { StatusBadge } from '#components/status-badge';

import { formatDateTime } from '../orders/model.js';
import type { InternalOrderRow, InternalOrderStatus } from './client.js';
import {
  INTERNAL_PRODUCTION_ENDPOINT,
  INTERNAL_PRODUCTION_PATH,
  INTERNAL_PRODUCTION_RESOURCE,
} from './page-id.js';

const DASH = <span className='text-muted-foreground'>—</span>;
const STATUSES: readonly InternalOrderStatus[] = ['draft', 'issued', 'completed'];

export function InternalOrderStatusBadge({
  status,
}: {
  readonly status: InternalOrderStatus;
}): ReactElement {
  const { t } = useTranslation();
  const tone =
    status === 'completed' ? 'success' : status === 'issued' ? 'info' : 'warning';
  return (
    <StatusBadge size='sm' tone={tone}>
      {t(`internalProduction.status.${status}`)}
    </StatusBadge>
  );
}

/**
 * RS-MFG-015：内部生产单列表。端点与状态机已在 W3-3 落地，这里只补客户端入口；
 * 详情里能下达、生产完成，并跳到领料 / 退料 / 成品入库。
 */
export default function InternalProductionPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const location = useLocation();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const view = useCan({
    resource: { type: 'composite', id: INTERNAL_PRODUCTION_RESOURCE },
    action: 'view',
  });
  const create = useCan({
    resource: { type: 'composite', id: INTERNAL_PRODUCTION_RESOURCE },
    action: 'create',
  });
  const list = useEntityList<InternalOrderRow>({
    path: INTERNAL_PRODUCTION_ENDPOINT,
    filterKeys: ['status'],
    enabled: view.can,
    pending: view.isPending,
  });
  const applied = list.filters.status ? 1 : 0;

  const columns = useMemo<ColumnDef<InternalOrderRow>[]>(
    () => [
      {
        id: 'docNo',
        header: t('internalProduction.fields.docNo'),
        cell: ({ row }) => (
          <RecordLink
            to={{
              pathname: `${INTERNAL_PRODUCTION_PATH}/${encodeURIComponent(row.original.id)}`,
              search: location.search,
            }}
          >
            {row.original.docNo}
          </RecordLink>
        ),
      },
      {
        id: 'demandDate',
        header: t('internalProduction.fields.demandDate'),
        cell: ({ row }) => row.original.demandDate?.slice(0, 10) ?? DASH,
      },
      {
        id: 'productionUser',
        header: t('internalProduction.fields.productionUser'),
        cell: ({ row }) => row.original.productionUser.name || DASH,
      },
      {
        id: 'status',
        header: t('erp.fields.status'),
        cell: ({ row }) => <InternalOrderStatusBadge status={row.original.status} />,
      },
      {
        id: 'remark',
        header: t('internalProduction.fields.remark'),
        cell: ({ row }) => row.original.remark || DASH,
      },
      {
        id: 'createdAt',
        header: t('internalProduction.fields.createdAt'),
        cell: ({ row }) => formatDateTime(row.original.createdAt, locale),
      },
    ],
    [t, locale, location.search],
  );

  const skeleton = list.skeleton;
  return (
    <ListPage
      title={t('internalProduction.title')}
      description={t('internalProduction.description')}
      actions={
        create.can ? (
          <NewButton
            to={`${INTERNAL_PRODUCTION_PATH}/new${location.search}`}
            label={t('internalProduction.actions.new')}
          />
        ) : undefined
      }
    >
      <DataTable<InternalOrderRow>
        rowLink={(row) => (skeleton ? undefined : `${INTERNAL_PRODUCTION_PATH}/${encodeURIComponent(row.original.id)}${location.search}`)}
        columns={
          skeleton
            ? skeletonColumns(columns, (row) => t('erp.list.loadingRow', { row }), false)
            : columns
        }
        data={skeleton ? skeletonRows<InternalOrderRow>(SKELETON_ROW_COUNT) : list.rows}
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
        onClearFilters={list.clearable ? list.clearFilters : undefined}
        filtered={list.filtered}
        pagination={!skeleton}
        showSelectedCount={false}
        emptyMessage={t('internalProduction.empty')}
        toolbar={() => (
          <FilterToggle
            expanded={filtersOpen}
            applied={applied}
            onClick={() => setFiltersOpen((open) => !open)}
          />
        )}
        filterPanel={
          filtersOpen ? (
            <FilterRow>
              <SelectFilter
                label={t('internalProduction.filters.status')}
                value={list.filters.status ?? ''}
                options={STATUSES.map((status) => ({
                  value: status,
                  label: t(`internalProduction.status.${status}`),
                }))}
                onChange={(value) => list.setFilter('status', value)}
              />
            </FilterRow>
          ) : undefined
        }
        summary={<ResultCount count={list.total} />}
      />
      <Outlet />
    </ListPage>
  );
}
