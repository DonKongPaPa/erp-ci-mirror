import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, useState, type ReactElement } from 'react';
import { Outlet, useLocation } from 'react-router';

import { DataTable } from '#components/data-table';
import {
  downloadCsv,
  toCsv,
  type ExportColumn,
} from '#components/erp/list-import-export-csv';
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
import { DateField } from '#components/erp/date-field';
import { Button } from '#components/ui/button';

import { useOptionPage } from '#components/erp/options';
import { formatNumber } from '../orders/model.js';
import { WorkOrdersClient } from './client.js';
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
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new WorkOrdersClient(api), [api]);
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
        id: 'goodProgress',
        header: t('workOrders.fields.goodProgress'),
        cell: ({ row }) => {
          const blocks = row.original.goodProgress ?? [];
          if (blocks.length === 0) return DASH;
          return (
            <span className='flex min-w-0 flex-wrap gap-1'>
              {blocks.map((block) => (
                <span
                  key={block.operationId}
                  className='rounded border border-border px-1 text-xs tabular-nums'
                >
                  {block.percent === null
                    ? DASH
                    : `${Math.round(block.percent * 100)}%`}
                </span>
              ))}
            </span>
          );
        },
      },
      {
        id: 'goodQty',
        header: t('workOrders.fields.goodQty'),
        cell: ({ row }) =>
          row.original.goodQty === undefined
            ? DASH
            : formatNumber(row.original.goodQty, locale),
      },
      {
        id: 'badQty',
        header: t('workOrders.fields.badQty'),
        cell: ({ row }) =>
          row.original.badQty === undefined
            ? DASH
            : formatNumber(row.original.badQty, locale),
      },
      {
        id: 'goodRate',
        header: t('workOrders.fields.goodRate'),
        cell: ({ row }) =>
          row.original.goodRate === undefined ||
          (row.original.goodQty === 0 && row.original.badQty === 0)
            ? DASH
            : `${Math.round(row.original.goodRate * 100)}%`,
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

  // RS-MFG-012：按当前筛选导出工单行；逐页取完再拼 CSV，不只导当前页。
  const [exporting, setExporting] = useState(false);
  const exportCsv = async (): Promise<void> => {
    setExporting(true);
    try {
      const pageSize = 100;
      const rows: WorkOrder[] = [];
      for (let page = 1; ; page += 1) {
        const result = await client.list({
          ...(list.filters.status ? { status: list.filters.status } : {}),
          ...(list.filters.salesOrderId
            ? { salesOrderId: list.filters.salesOrderId }
            : {}),
          ...(list.filters.productId
            ? { productId: list.filters.productId }
            : {}),
          ...(list.filters.from ? { from: list.filters.from } : {}),
          ...(list.filters.to ? { to: list.filters.to } : {}),
          page,
          pageSize,
        });
        rows.push(...result.items);
        if (result.items.length === 0 || rows.length >= result.total) break;
      }
      const exportColumns: readonly ExportColumn<WorkOrder>[] = [
        { key: 'docNo', label: t('workOrders.fields.docNo'), value: (row) => row.docNo },
        { key: 'salesOrder', label: t('workOrders.fields.salesOrder'), value: (row) => row.salesOrder?.orderNo ?? '' },
        { key: 'product', label: t('workOrders.fields.product'), value: (row) => `${row.product.code} ${row.product.name}` },
        { key: 'planQty', label: t('workOrders.fields.planQty'), value: (row) => row.planQty },
        {
          key: 'goodProgress',
          label: t('workOrders.fields.goodProgress'),
          value: (row) =>
            (row.goodProgress ?? [])
              .map((block) =>
                block.percent === null ? '' : `${Math.round(block.percent * 100)}%`)
              .join(' / '),
        },
        { key: 'goodQty', label: t('workOrders.fields.goodQty'), value: (row) => row.goodQty ?? '' },
        { key: 'badQty', label: t('workOrders.fields.badQty'), value: (row) => row.badQty ?? '' },
        {
          key: 'goodRate',
          label: t('workOrders.fields.goodRate'),
          value: (row) =>
            row.goodQty === 0 && row.badQty === 0
              ? ''
              : `${Math.round((row.goodRate ?? 0) * 100)}%`,
        },
        { key: 'demandDate', label: t('workOrders.fields.demandDate'), value: (row) => row.demandDate?.slice(0, 10) ?? '' },
        { key: 'status', label: t('erp.fields.status'), value: (row) => t(`workOrders.status.${row.status}`) },
      ];
      downloadCsv('work-orders.csv', toCsv(exportColumns, rows));
      toaster.show({ type: 'success', title: t('workOrders.exportSuccess') });
    } catch {
      toaster.show({ type: 'error', title: t('workOrders.exportFailed') });
    } finally {
      setExporting(false);
    }
  };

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
        rowLink={(row) => (list.skeleton ? undefined : `${WORK_ORDERS_PATH}/${encodeURIComponent(row.original.id)}${location.search}`)}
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
          <>
            <FilterToggle
              expanded={filtersOpen}
              applied={applied}
              onClick={() => setFiltersOpen((open) => !open)}
            />
            {view.can ? (
              <Button
                variant='outline'
                disabled={exporting}
                onClick={() => void exportCsv()}
              >
                {t('workOrders.actions.export')}
              </Button>
            ) : null}
          </>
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
                <DateField
                  ariaLabel={t('workOrders.filters.from')}
                  value={list.filters.from ?? ''}
                  onChange={(value) =>
                    list.setFilter('from', value)
                  }
                />
              </div>
              <div className='flex w-44 flex-col gap-1.5'>
                <span className='text-sm font-medium'>
                  {t('workOrders.filters.to')}
                </span>
                <DateField
                  ariaLabel={t('workOrders.filters.to')}
                  value={list.filters.to ?? ''}
                  onChange={(value) => list.setFilter('to', value)}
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
