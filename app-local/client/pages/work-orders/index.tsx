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
import { Input } from '#components/ui/input';

import { useOptionPage } from '#components/erp/options';
import { formatNumber } from '../orders/model.js';
import { WORK_ORDERS_LIST_KEYS, WORK_ORDERS_PATH } from './page-id.js';
import { statusTone, type WorkOrder } from './model.js';

interface OptionRow {
  readonly id: string;
  readonly orderNo?: string;
  readonly code?: string;
  readonly name?: string;
}

const DASH = <span className='text-muted-foreground'>—</span>;

/** R-023 W3-3 工单列表：四态中文徽标、销售订单 / 成品 / 日期范围筛选，不画工价、单价、金额。 */
export default function WorkOrdersPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const location = useLocation();
  const view = useCan({
    resource: { type: 'composite', id: 'workOrders' },
    action: 'view',
  });
  const create = useCan({
    resource: { type: 'composite', id: 'workOrders' },
    action: 'create',
  });
  const list = useEntityList<WorkOrder>({
    path: 'work-orders',
    filterKeys: WORK_ORDERS_LIST_KEYS,
    enabled: view.can,
    pending: view.isPending,
  });
  const [filtersOpen, setFiltersOpen] = useState(false);
  // 筛选项的下拉来自服务端摘要，只列标识与名称，不把金额带进页面。
  const sales = useOptionPage<OptionRow>('sales-orders', view.can);
  const products = useOptionPage<OptionRow>('items', view.can);

  const statusOptions = [
    { value: 'issued', label: t('workOrders.status.issued') },
    { value: 'online', label: t('workOrders.status.online') },
    { value: 'completed', label: t('workOrders.status.completed') },
    { value: 'closed', label: t('workOrders.status.closed') },
  ];
  const applied = [
    'status',
    'salesOrderId',
    'productId',
    'from',
    'to',
  ].filter((key) => Boolean(list.filters[key] ?? '')).length;

  const columns = useMemo<ColumnDef<WorkOrder>[]>(
    () => [
      {
        id: 'docNo',
        header: t('workOrders.fields.docNo'),
        cell: ({ row }) => (
          <RecordLink
            to={{
              pathname: `${WORK_ORDERS_PATH}/${encodeURIComponent(row.original.id)}`,
              search: location.search,
            }}
          >
            {row.original.docNo}
          </RecordLink>
        ),
      },
      {
        id: 'salesOrder',
        header: t('workOrders.fields.salesOrder'),
        cell: ({ row }) => row.original.salesOrder?.orderNo ?? DASH,
      },
      {
        id: 'product',
        header: t('workOrders.fields.product'),
        cell: ({ row }) => (
          <span className='flex min-w-0 flex-col'>
            <span className='font-medium tabular-nums'>
              {row.original.product.code}
            </span>
            <span className='wrap-anywhere'>{row.original.product.name}</span>
          </span>
        ),
      },
      {
        id: 'planQty',
        header: t('workOrders.fields.planQty'),
        cell: ({ row }) => (
          <span className='tabular-nums'>
            {formatNumber(row.original.planQty, locale)}
          </span>
        ),
      },
      {
        id: 'demandDate',
        header: t('workOrders.fields.demandDate'),
        cell: ({ row }) => row.original.demandDate?.slice(0, 10) ?? DASH,
      },
      {
        id: 'status',
        header: t('erp.fields.status'),
        cell: ({ row }) => (
          <StatusBadge
            size='sm'
            tone={statusTone(row.original.status)}
            data-testid={`work-order-status-${row.original.id}`}
          >
            {t(`workOrders.status.${row.original.status}`)}
          </StatusBadge>
        ),
      },
    ],
    [t, locale, location.search],
  );

  return (
    <ListPage
      title={t('workOrders.title')}
      description={t('workOrders.description')}
      actions={
        create.can ? (
          <NewButton
            to={`${WORK_ORDERS_PATH}/new${location.search}`}
            label={t('workOrders.actions.new')}
          />
        ) : undefined
      }
    >
      <DataTable<WorkOrder>
        columns={
          list.skeleton
            ? skeletonColumns(columns, (row) => t('erp.list.loadingRow', { row }), false)
            : columns
        }
        data={list.skeleton ? skeletonRows<WorkOrder>(SKELETON_ROW_COUNT) : list.rows}
        getRowId={(row, index) => (list.skeleton ? `skeleton-${index}` : row.id)}
        manualPagination
        rowCount={list.total}
        paginationState={list.paginationState}
        onPaginationChange={list.onPaginationChange}
        pageSizeOptions={list.pageSizeOptions}
        pageSize={20}
        sortableColumns={list.sortableColumns}
        loading={list.loading}
        loadingIdentity={list.requestPath}
        listState={list.skeleton ? undefined : list.listState}
        onRetry={list.reload}
        onClearFilters={list.clearable ? list.clearFilters : undefined}
        filtered={list.filtered}
        pagination={!list.skeleton}
        showSelectedCount={false}
        emptyMessage={t('workOrders.empty')}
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
                label={t('workOrders.filters.status')}
                value={list.filters.status ?? ''}
                options={statusOptions}
                onChange={(value) => list.setFilter('status', value)}
              />
              <SelectFilter
                label={t('workOrders.filters.salesOrder')}
                value={list.filters.salesOrderId ?? ''}
                options={(sales.items ?? []).map((row) => ({
                  value: row.id,
                  label: row.orderNo ?? row.id,
                }))}
                onChange={(value) => list.setFilter('salesOrderId', value)}
              />
              <SelectFilter
                label={t('workOrders.filters.product')}
                value={list.filters.productId ?? ''}
                options={(products.items ?? []).map((row) => ({
                  value: row.id,
                  label: row.code ? `${row.code} ${row.name ?? ''}` : (row.name ?? row.id),
                }))}
                onChange={(value) => list.setFilter('productId', value)}
              />
              <div className='flex w-44 flex-col gap-1.5'>
                <span className='text-sm font-medium'>
                  {t('workOrders.filters.from')}
                </span>
                {/* ui-component-exception: 项目尚无日期选择器与日历依赖，沿用 stock-docs 的原生日期输入；补 DatePicker 要先引依赖，超出本片范围 */}
                <Input
                  type='date'
                  aria-label={t('workOrders.filters.from')}
                  value={list.filters.from ?? ''}
                  onChange={(event) =>
                    list.setFilter('from', event.target.value)
                  }
                />
              </div>
              <div className='flex w-44 flex-col gap-1.5'>
                <span className='text-sm font-medium'>
                  {t('workOrders.filters.to')}
                </span>
                {/* ui-component-exception: 项目尚无日期选择器与日历依赖，沿用 stock-docs 的原生日期输入；补 DatePicker 要先引依赖，超出本片范围 */}
                <Input
                  type='date'
                  aria-label={t('workOrders.filters.to')}
                  value={list.filters.to ?? ''}
                  onChange={(event) => list.setFilter('to', event.target.value)}
                />
              </div>
            </FilterRow>
          ) : undefined
        }
      />
      <Outlet />
    </ListPage>
  );
}
