import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, useState, type ReactElement } from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { Input } from '#components/ui/input';
import { DataTable } from '#components/data-table';
import { DateField } from '#components/erp/date-field';
import {
  FilterRow,
  FilterToggle,
  ListPage,
  ListSearch,
  NewButton,
  ResultCount,
} from '#components/erp/list-page';
import {
  SKELETON_ROW_COUNT,
  skeletonColumns,
  skeletonRows,
} from '#components/erp/list-skeleton';
import { useEntityList } from '#components/erp/list-state';
import { RowActions } from '#components/row-actions';

import { SupplierQuotationsClient, type SupplierQuotationListRow } from './client.js';
import { formatAmount } from '../orders/model.js';
import { SUPPLIER_QUOTATIONS_LIST_KEYS, SUPPLIER_QUOTATIONS_RESOURCE } from './page-id.js';

const DASH = <span className='text-muted-foreground'>—</span>;

/**
 * 供应商报价列表（`/supplier-quotations`，R-071 条目 10 / R-015）。
 * 列照设计验收：单号 / 供应商 / 物品编号 / 物品名称 / 报价方式 / 报价日期，
 * 另加含税单价与价格有效期；搜索「物品 / 供应商」；展开筛选报价日期、有效期、报价方式。
 * 行动作只有「作废」（设计不提供删除，作废只改状态），按 supplierQuotations.void 显隐。
 */
export default function SupplierQuotationsPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const location = useLocation();
  const view = useCan({ resource: SUPPLIER_QUOTATIONS_RESOURCE, action: 'view' });
  const create = useCan({ resource: SUPPLIER_QUOTATIONS_RESOURCE, action: 'create' });
  const voidAction = useCan({ resource: SUPPLIER_QUOTATIONS_RESOURCE, action: 'void' });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const client = useMemo(() => new SupplierQuotationsClient(api), [api]);

  const list = useEntityList<SupplierQuotationListRow>({
    path: 'supplier-quotations',
    filterKeys: SUPPLIER_QUOTATIONS_LIST_KEYS,
    searchable: true,
    enabled: view.can,
    pending: view.isPending,
  });
  const applied = SUPPLIER_QUOTATIONS_LIST_KEYS.filter(
    (key) => Boolean(list.filters[key] ?? ''),
  ).length;

  const columns: ColumnDef<SupplierQuotationListRow>[] = [
    {
      id: 'quotationNo',
      header: t('supplierQuotations.fields.quotationNo'),
      cell: ({ row }) => <span className='font-medium'>{row.original.quotationNo}</span>,
    },
    {
      id: 'supplier',
      header: t('supplierQuotations.fields.supplier'),
      cell: ({ row }) => {
        const supplier = row.original.supplier;
        return (
          <Link to={`/suppliers/${encodeURIComponent(supplier.id)}${location.search}`}>
            {`${supplier.code} ${supplier.name}`.trim()}
          </Link>
        );
      },
    },
    {
      id: 'itemCode',
      header: t('supplierQuotations.fields.itemCode'),
      cell: ({ row }) => row.original.item.code,
    },
    {
      id: 'itemName',
      header: t('supplierQuotations.fields.itemName'),
      cell: ({ row }) => row.original.item.name,
    },
    {
      id: 'quoteMethod',
      header: t('supplierQuotations.fields.quoteMethod'),
      cell: ({ row }) => row.original.quoteMethod,
    },
    {
      id: 'quoteDate',
      header: t('supplierQuotations.fields.quoteDate'),
      cell: ({ row }) => row.original.quoteDate,
    },
    {
      id: 'taxIncludedPrice',
      header: t('supplierQuotations.fields.taxIncludedPrice'),
      cell: ({ row }) =>
        row.original.taxIncludedPrice === null ||
        row.original.taxIncludedPrice === undefined ? (
          DASH
        ) : (
          <span className='tabular-nums'>
            {formatAmount(row.original.taxIncludedPrice, locale)}
          </span>
        ),
    },
    {
      id: 'validity',
      header: t('supplierQuotations.fields.validity'),
      cell: ({ row }) => {
        if (row.original.validFrom === null && row.original.validUntil === null) return DASH;
        return `${row.original.validFrom ?? '…'} ~ ${row.original.validUntil ?? '…'}`;
      },
    },
    {
      id: 'status',
      header: t('erp.fields.status'),
      cell: ({ row }) =>
        row.original.status === 'void' ? (
          <span className='text-muted-foreground'>{t('supplierQuotations.status.void')}</span>
        ) : null,
    },
  ];
  if (voidAction.can)
    columns.push({
      id: 'actions',
      header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
      cell: ({ row }) =>
        row.original.status === 'active' ? (
          <RowActions
            label={t('erp.fields.actionsFor', { name: row.original.quotationNo })}
            actions={[
              {
                key: 'void',
                label: t('supplierQuotations.voidAction'),
                destructive: true,
                onClick: () => {
                  void client.voidQuotation(row.original.id)
                    .then(() => {
                      toaster.show({
                        type: 'success',
                        title: t('supplierQuotations.voidedToast'),
                      });
                      list.reload();
                    })
                    .catch(() => {
                      toaster.show({
                        type: 'error',
                        title: t('supplierQuotations.voidFailedToast'),
                      });
                    });
                },
              },
            ]}
          />
        ) : null,
    });

  const skeleton = list.skeleton;
  return (
    <ListPage
      title={t('supplierQuotations.title')}
      description={t('supplierQuotations.description')}
      actions={
        create.can ? (
          <NewButton
            to={`/supplier-quotations/new${list.filters.supplierId
              ? `?supplierId=${encodeURIComponent(list.filters.supplierId)}`
              : ''}`}
            label={t('supplierQuotations.newTitle')}
          />
        ) : undefined
      }
    >
      <DataTable<SupplierQuotationListRow>
        rowLink={(row) => (skeleton ? undefined : `/suppliers/${encodeURIComponent(row.original.supplier.id)}${location.search}`)}
        columns={
          skeleton
            ? skeletonColumns(
                columns,
                (row) => t('erp.list.loadingRow', { row }),
                voidAction.can,
              )
            : columns
        }
        data={skeleton ? skeletonRows<SupplierQuotationListRow>(SKELETON_ROW_COUNT) : list.rows}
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
        emptyMessage={t('supplierQuotations.empty')}
        search={
          <ListSearch
            value={list.q}
            onSearch={list.setSearch}
            label={t('supplierQuotations.searchLabel')}
          />
        }
        summary={<ResultCount count={list.total} />}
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
              <DateField
                label={t('supplierQuotations.filters.from')}
                value={list.filters.from ?? ''}
                onChange={(next) => list.setFilter('from', next)}
              />
              <DateField
                label={t('supplierQuotations.filters.to')}
                value={list.filters.to ?? ''}
                onChange={(next) => list.setFilter('to', next)}
              />
              <DateField
                label={t('supplierQuotations.filters.validOn')}
                value={list.filters.validOn ?? ''}
                onChange={(next) => list.setFilter('validOn', next)}
              />
              <div className='flex w-40 flex-col gap-1.5'>
                <span className='text-sm font-medium'>
                  {t('supplierQuotations.fields.quoteMethod')}
                </span>
                <Input
                  aria-label={t('supplierQuotations.fields.quoteMethod')}
                  value={list.filters.quoteMethod ?? ''}
                  onChange={(event) => list.setFilter('quoteMethod', event.target.value)}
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
