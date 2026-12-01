import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import { useMemo, useState, type ReactElement } from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { Input } from '#components/ui/input';
import { DataTable } from '#components/data-table';
import { ActiveBadge } from '#components/erp/detail';
import {
  FilterRow,
  FilterToggle,
  ListPage,
  ListSearch,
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
import { RowActions } from '#components/row-actions';

import type { SupplierRow } from './client.js';
import { SUPPLIERS_LIST_KEYS, SUPPLIERS_RESOURCE } from './page-id.js';
import { PURCHASE_ORDERS_RESOURCE } from '../purchase-orders/page-id.js';

/** 供应商列表（`/suppliers`）：列照复刻清单；「关联订单」入口按 purchaseOrders.view 显隐。 */
export default function SuppliersPage(): ReactElement {
  const { t } = useTranslation();
  const location = useLocation();
  const view = useCan({ resource: SUPPLIERS_RESOURCE, action: 'view' });
  const create = useCan({ resource: SUPPLIERS_RESOURCE, action: 'create' });
  const update = useCan({ resource: SUPPLIERS_RESOURCE, action: 'update' });
  const orderView = useCan({ resource: PURCHASE_ORDERS_RESOURCE, action: 'view' });
  const pending = view.isPending || orderView.isPending;
  const [filtersOpen, setFiltersOpen] = useState(false);

  const list = useEntityList<SupplierRow>({
    path: 'suppliers',
    filterKeys: SUPPLIERS_LIST_KEYS,
    searchable: true,
    enabled: view.can,
    pending,
  });
  // 复刻补齐（第三批，R-015）：展示状态用 status 的别名；自定义字段按名称 + 值精确匹配。
  const applied = SUPPLIERS_LIST_KEYS.filter(
    (key) => Boolean(list.filters[key] ?? ''),
  ).length;
  const statuses = [
    { value: 'active', label: t('erp.status.active') },
    { value: 'inactive', label: t('erp.status.inactive') },
  ];
  const columns = useMemo<ColumnDef<SupplierRow>[]>(() => {
    const detailLink = (supplier: SupplierRow) =>
      `/suppliers/${encodeURIComponent(supplier.id)}${location.search}`;
    const base: ColumnDef<SupplierRow>[] = [
      {
        id: 'code',
        header: t('erp.fields.code'),
        cell: ({ row }) => (
          <RecordLink to={detailLink(row.original)}>{row.original.code}</RecordLink>
        ),
      },
      {
        id: 'name',
        header: t('erp.fields.name'),
        cell: ({ row }) => row.original.name,
      },
      {
        id: 'primaryContact',
        header: t('suppliers.fields.contact'),
        cell: ({ row }) => row.original.primaryContact?.name ?? (
          <span className='text-muted-foreground'>—</span>
        ),
      },
      {
        id: 'group',
        header: t('suppliers.fields.group'),
        cell: ({ row }) => row.original.group ?? (
          <span className='text-muted-foreground'>—</span>
        ),
      },
      {
        id: 'phone',
        header: t('erp.fields.phone'),
        cell: ({ row }) => row.original.phone ?? (
          <span className='text-muted-foreground'>—</span>
        ),
      },
      {
        id: 'email',
        header: t('erp.fields.email'),
        cell: ({ row }) => row.original.email ?? (
          <span className='text-muted-foreground'>—</span>
        ),
      },
      {
        id: 'title',
        header: t('suppliers.contact.title'),
        cell: ({ row }) => row.original.primaryContact?.title ?? (
          <span className='text-muted-foreground'>—</span>
        ),
      },
      {
        id: 'buyer',
        header: t('suppliers.fields.buyer'),
        cell: ({ row }) => row.original.buyer?.name ?? (
          <span className='text-muted-foreground'>—</span>
        ),
      },
      {
        id: 'status',
        header: t('erp.fields.status'),
        cell: ({ row }) => (
          <ActiveBadge active={row.original.status === 'active'} />
        ),
      },
    ];
    // 没有采购订单读权限时连按钮和订单数都不画；直接敲地址仍由目标页回 403。
    if (orderView.can)
      base.push({
        id: 'relatedOrders',
        header: t('suppliers.relatedOrders'),
        cell: ({ row }) => (
          <Link
            to={`/purchase-orders?supplierId=${encodeURIComponent(row.original.id)}`}
          >
            {t('suppliers.relatedOrdersCount', {
              count: row.original.relatedOrderCount ?? 0,
            })}
          </Link>
        ),
      });
    // 没有任何写权限时整列操作都不画。
    if (update.can)
      base.push({
        id: 'actions',
        header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
        cell: ({ row }: CellContext<SupplierRow, unknown>) => (
          <RowActions
            label={t('erp.fields.actionsFor', { name: row.original.name })}
            actions={[
              {
                key: 'edit',
                label: t('erp.actions.edit'),
                render: <Link to={`${detailLink(row.original)}/edit`} />,
              },
            ]}
          />
        ),
      });
    return base;
  }, [t, orderView.can, update.can, location.search]);

  const skeleton = list.skeleton;
  return (
    <ListPage
      title={t('suppliers.title')}
      description={t('suppliers.description')}
      actions={
        create.can ? (
          <NewButton to='/suppliers/new' label={t('suppliers.newTitle')} />
        ) : undefined
      }
    >
      <DataTable<SupplierRow>
        columns={
          skeleton
            ? skeletonColumns(
                columns,
                (row) => t('erp.list.loadingRow', { row }),
                orderView.can || update.can,
              )
            : columns
        }
        data={skeleton ? skeletonRows<SupplierRow>(SKELETON_ROW_COUNT) : list.rows}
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
        emptyMessage={t('suppliers.empty')}
        search={
          <ListSearch
            value={list.q}
            onSearch={list.setSearch}
            label={t('suppliers.searchLabel')}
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
              <SelectFilter
                label={t('suppliers.filters.displayStatus')}
                value={list.filters.displayStatus ?? ''}
                options={statuses}
                onChange={(value) => list.setFilter('displayStatus', value)}
              />
              <div className='flex w-44 flex-col gap-1.5'>
                <span className='text-sm font-medium'>
                  {t('suppliers.filters.customFieldName')}
                </span>
                <Input
                  aria-label={t('suppliers.filters.customFieldName')}
                  value={list.filters.customFieldName ?? ''}
                  onChange={(event) =>
                    list.setFilter('customFieldName', event.target.value)
                  }
                />
              </div>
              <div className='flex w-44 flex-col gap-1.5'>
                <span className='text-sm font-medium'>
                  {t('suppliers.filters.customFieldValue')}
                </span>
                <Input
                  aria-label={t('suppliers.filters.customFieldValue')}
                  value={list.filters.customFieldValue ?? ''}
                  onChange={(event) =>
                    list.setFilter('customFieldValue', event.target.value)
                  }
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
