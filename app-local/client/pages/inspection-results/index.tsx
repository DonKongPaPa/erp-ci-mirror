import { useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import {
  useEffect,
  useMemo,
  useState,
  type ReactElement,
} from 'react';
import { useSearchParams } from 'react-router';

import { DataTable } from '#components/data-table';
import {
  FilterRow,
  FilterToggle,
  ListPage,
  ListSearch,
  ResultCount,
  SelectFilter,
} from '#components/erp/list-page';
import {
  SKELETON_ROW_COUNT,
  skeletonColumns,
  skeletonRows,
} from '#components/erp/list-skeleton';
import { useEntityList } from '#components/erp/list-state';
import { PartnerFilter } from '#components/erp/partner-filter';
import { LongTextPreview } from '#components/long-text';
import { RecordCard, RecordCardSkeleton } from '#components/erp/record-card';
import { RecordLink } from '#components/record-link';

import {
  InspectionsClient,
  type InspectionSummary,
} from '../inspections/client.js';
import { Dash, InspectionStatusBadge } from '../inspections/fields.js';
import { DateFilter } from '../orders/fields.js';
import type { Choice } from '../orders/reference.js';
import { INSPECTION_RESULTS_RESOURCE } from './page-id.js';

/** 检验结果的口径：只出完成检验的三种状态，待检与作废不进这张列表（RS-IQC-007）。 */
const RESULTS_STATUSES = ['passed', 'partial', 'failed'] as const;
/** 不选具体状态时按设计口径传多值；单选时传单值。 */
const ALL_RESULTS_STATUS = RESULTS_STATUSES.join(',');

/**
 * 采购检验结果列表（RS-IQC-007，R-071 检验侧条目 6）：只读，数据全部来自
 * `GET /inspections`，不复制数据也不另建报表。默认按三种完成状态筛；
 * 状态、采购单号、供应商、日期与关键字筛选都写进地址栏。
 */
export default function InspectionResultsPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const client = useMemo(() => new InspectionsClient(api), [api]);
  const view = useCan({ resource: INSPECTION_RESULTS_RESOURCE, action: 'view' });
  // status 由页面自己读写地址栏：地址栏不带时按三种完成状态查。不放进 filterKeys ——
  // 空的筛选值会在 compact 里清掉 fixed，默认口径就丢了。
  const [params, setParams] = useSearchParams();
  const statusParam = params.get('status') ?? '';
  const fixed = useMemo(
    () => ({ status: statusParam === '' ? ALL_RESULTS_STATUS : statusParam }),
    [statusParam],
  );
  const list = useEntityList<InspectionSummary>({
    path: 'inspections',
    fixed,
    filterKeys: ['purchaseOrderId', 'supplierId', 'from', 'to'],
    enabled: view.can,
    pending: view.isPending,
  });

  const setStatusParam = (value: string): void => {
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        next.delete('page');
        if (value) next.set('status', value);
        else next.delete('status');
        return next;
      },
      { replace: true },
    );
  };
  /** 「清除筛选」把页面自管的 status 一并清掉。 */
  const clearAllFilters = (): void => {
    setStatusParam('');
    list.clearFilters();
  };

  const [orders, setOrders] = useState<readonly {
    id: string; orderNo: string; supplier: { id: string; name: string } | null;
  }[]>([]);
  useEffect(() => {
    if (!view.can) return;
    const controller = new AbortController();
    client
      .orderOptions({ page: 1, pageSize: 100 })
      .then((page) => {
        if (!controller.signal.aborted) setOrders(page.items);
      })
      .catch(() => {
        if (!controller.signal.aborted) setOrders([]);
      });
    return () => controller.abort();
  }, [client, view.can]);

  const applied = [
    statusParam,
    list.filters.purchaseOrderId,
    list.filters.supplierId,
    list.filters.from,
    list.filters.to,
  ].filter(Boolean).length;
  const [expanded, setExpanded] = useState(false);
  const filtersOpen = expanded || applied > 0;

  const columns = useMemo<ColumnDef<InspectionSummary>[]>(() => [
    {
      id: 'docNo',
      header: t('inspections.fields.docNo'),
      cell: ({ row }) => (
        <RecordLink to={`/inspections/${encodeURIComponent(row.original.id)}`}>
          {row.original.docNo}
        </RecordLink>
      ),
    },
    {
      id: 'inspectionDate',
      header: t('inspections.fields.inspectionDate'),
      cell: ({ row }) => (
        <span className='tabular-nums'>{row.original.inspectionDate}</span>
      ),
    },
    {
      id: 'purchaseOrder',
      header: t('inspections.fields.purchaseOrder'),
      cell: ({ row }) => row.original.purchaseOrder?.orderNo || <Dash />,
    },
    {
      id: 'supplier',
      header: t('inspections.fields.supplier'),
      cell: ({ row }) => row.original.supplier?.name ?? <Dash />,
    },
    {
      id: 'itemSummary',
      header: t('inspections.fields.itemSummary'),
      cell: ({ row }) => {
        const items = row.original.itemSummary ?? [];
        if (items.length === 0) return <Dash />;
        return (
          <span className='break-words'>
            {items.map((item) => `${item.code} ${item.name}`).join('、')}
          </span>
        );
      },
    },
    {
      id: 'inspector',
      header: t('inspections.fields.inspector'),
      cell: ({ row }) => row.original.inspector?.name ?? <Dash />,
    },
    {
      id: 'createdBy',
      header: t('inspections.fields.createdBy'),
      cell: ({ row }) => row.original.createdBy?.name ?? <Dash />,
    },
    {
      id: 'status',
      header: t('erp.fields.status'),
      cell: ({ row }) => <InspectionStatusBadge status={row.original.status} />,
    },
    {
      id: 'remark',
      header: t('inspections.fields.remark'),
      cell: ({ row }) =>
        row.original.remark ? (
          <LongTextPreview label={t('inspections.fields.remark')} lines={2}>
            {row.original.remark}
          </LongTextPreview>
        ) : (
          <Dash />
        ),
    },
  ], [t]);

  const orderChoices: Choice[] = orders.map((order) => ({
    value: order.id,
    label: order.orderNo,
  }));
  const supplierMap = new Map<string, string>();
  for (const order of orders) {
    if (order.supplier) supplierMap.set(order.supplier.id, order.supplier.name);
  }
  const supplierChoices: Choice[] = [...supplierMap].map(([value, label]) => ({
    value, label,
  }));

  const skeleton = list.skeleton;
  return (
    <ListPage
      title={t('inspectionResults.title')}
      description={t('inspectionResults.description')}
    >
      <DataTable<InspectionSummary>
        rowLink={(row) => (skeleton ? undefined : `/inspections/${encodeURIComponent(row.original.id)}`)}
        columns={
          skeleton
            ? skeletonColumns(columns, (row) => t('erp.list.loadingRow', { row }), true)
            : columns
        }
        data={skeleton ? skeletonRows<InspectionSummary>(SKELETON_ROW_COUNT) : list.rows}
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
        onClearFilters={clearAllFilters}
        filtered={list.filtered}
        pagination={!skeleton}
        showSelectedCount={false}
        emptyMessage={t('inspectionResults.empty')}
        getColumnLabel={(column) => {
          const header = column.columnDef.header;
          return typeof header === 'string' ? header : column.id;
        }}
        renderCard={
          skeleton
            ? () => <RecordCardSkeleton />
            : (row) => (
                // 手机卡片（RS-IQC-007 验收第 5 条 + R-101）：逐字段带列名。
                <RecordCard
                  to={`/inspections/${encodeURIComponent(row.original.id)}`}
                  title={row.original.docNo}
                  status={<InspectionStatusBadge status={row.original.status} />}
                  fields={[
                    {
                      label: t('inspections.fields.itemSummary'),
                      value: (
                        <span className='break-words'>
                          {(row.original.itemSummary ?? [])
                            .map((item) => `${item.code} ${item.name}`)
                            .join('、') || <Dash />}
                        </span>
                      ),
                    },
                    {
                      label: t('inspections.fields.supplier'),
                      value: row.original.supplier?.name ?? <Dash />,
                    },
                    {
                      label: t('inspections.fields.inspectionDate'),
                      value: (
                        <span className='tabular-nums'>
                          {row.original.inspectionDate}
                        </span>
                      ),
                    },
                  ]}
                />
              )
        }
        search={
          <ListSearch
            value={list.q}
            onSearch={list.setSearch}
            label={t('inspections.search')}
          />
        }
        toolbar={() => (
          <>
            <FilterToggle
              expanded={filtersOpen}
              applied={applied}
              onClick={() => setExpanded(!filtersOpen)}
            />
            <ResultCount count={list.total} />
          </>
        )}
        filterPanel={
          filtersOpen ? (
            <FilterRow>
              <SelectFilter
                label={t('inspections.filters.status')}
                value={statusParam}
                options={[
                  { value: '', label: t('inspectionResults.filters.all') },
                  ...RESULTS_STATUSES.map((status) => ({
                    value: status,
                    label: t(`inspections.status.${status}`),
                  })),
                ]}
                onChange={setStatusParam}
              />
              <SelectFilter
                label={t('inspections.filters.purchaseOrder')}
                value={list.filters.purchaseOrderId ?? ''}
                options={orderChoices}
                onChange={(value) => list.setFilter('purchaseOrderId', value)}
              />
              <PartnerFilter
                kind='supplier'
                label={t('inspections.filters.supplier')}
                value={list.filters.supplierId ?? ''}
                options={supplierChoices}
                onChange={(value) => list.setFilter('supplierId', value)}
              />
              <DateFilter
                label={t('inspections.filters.from')}
                value={list.filters.from ?? ''}
                onChange={(iso) => list.setFilter('from', iso)}
              />
              <DateFilter
                label={t('inspections.filters.to')}
                value={list.filters.to ?? ''}
                end
                onChange={(iso) => list.setFilter('to', iso)}
              />
            </FilterRow>
          ) : undefined
        }
      />
    </ListPage>
  );
}
