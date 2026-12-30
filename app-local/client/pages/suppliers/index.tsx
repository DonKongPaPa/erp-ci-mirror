import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useApiClient } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import { useCallback, useMemo, useState, type ReactElement } from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { Input } from '#components/ui/input';
import { DataTable } from '#components/data-table';
import { ActiveBadge } from '#components/erp/detail';
import { ListImportExport } from '#components/erp/list-import-export';
import type { ExportColumn } from '#components/erp/list-import-export-csv';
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
import { StatusBadge } from '#components/status-badge';

import { SuppliersClient, type SupplierRow } from './client.js';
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
  // 导入页只在系统设置露出，页面授权同样不给业务角色。
  const importAccess = useCan({
    resource: { type: 'page', id: 'imports' }, action: 'access',
  });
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

  const api = useApiClient();
  const client = useMemo(() => new SuppliersClient(api), [api]);
  const [busyId, setBusyId] = useState<string | null>(null);
  /** RS-PUR-007：只发送被切换的那一个键；成功后回读列表，状态徽标随之变化。 */
  const setFlag = useCallback(
    async (
      supplier: SupplierRow,
      patch: { readonly hiddenFromMall?: boolean; readonly isRecommended?: boolean },
    ) => {
      if (busyId !== null) return;
      setBusyId(supplier.id);
      try {
        await client.update(supplier.id, patch);
        list.reload();
      } finally {
        setBusyId(null);
      }
    },
    [busyId, client, list],
  );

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
        cell: ({ row }) => (
          <span className='flex min-w-0 flex-wrap items-center gap-1'>
            <span className='min-w-0 truncate'>{row.original.name}</span>
            {row.original.hiddenFromMall ? (
              <StatusBadge size='sm'>{t('suppliers.hidden')}</StatusBadge>
            ) : null}
            {row.original.isRecommended ? (
              <StatusBadge size='sm'>{t('suppliers.recommended')}</StatusBadge>
            ) : null}
          </span>
        ),
      },
      {
        id: 'legacyAccount',
        header: t('suppliers.fields.legacyAccount'),
        cell: ({ row }) => row.original.legacyAccount ?? (
          <span className='text-muted-foreground'>—</span>
        ),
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
              // RS-PUR-007：两项状态标记按 suppliers.update 裁切，只发被切换的键。
              update.can && {
                key: 'toggleHidden',
                label: t(row.original.hiddenFromMall
                  ? 'suppliers.actions.showInMall'
                  : 'suppliers.actions.hideFromMall'),
                disabled: busyId === row.original.id,
                onClick: () => void setFlag(row.original, {
                  hiddenFromMall: !row.original.hiddenFromMall,
                }),
              },
              update.can && {
                key: 'toggleRecommend',
                label: t(row.original.isRecommended
                  ? 'suppliers.actions.unrecommend'
                  : 'suppliers.actions.recommend'),
                disabled: busyId === row.original.id,
                onClick: () => void setFlag(row.original, {
                  isRecommended: !row.original.isRecommended,
                }),
              },
            ]}
          />
        ),
      });
    return base;
  }, [t, orderView.can, update.can, location.search, busyId, setFlag]);

  // RS-PUR-005：导出当前页的供应商行；列与列表一致，联系方式照列表原样暴露，不额外取档案。
  const exportColumns = useMemo<ExportColumn<SupplierRow>[]>(() => [
    { key: 'code', label: t('erp.fields.code'), value: (row) => row.code },
    { key: 'name', label: t('erp.fields.name'), value: (row) => row.name },
    {
      key: 'primaryContact',
      label: t('suppliers.fields.contact'),
      value: (row) => row.primaryContact?.name,
    },
    { key: 'group', label: t('suppliers.fields.group'), value: (row) => row.group },
    { key: 'phone', label: t('erp.fields.phone'), value: (row) => row.phone },
    { key: 'email', label: t('erp.fields.email'), value: (row) => row.email },
    {
      key: 'buyer',
      label: t('suppliers.fields.buyer'),
      value: (row) => row.buyer?.name,
    },
    { key: 'status', label: t('erp.fields.status'), value: (row) => row.status },
  ], [t]);

  const skeleton = list.skeleton;
  return (
    <ListPage
      title={t('suppliers.title')}
      description={t('suppliers.description')}
      actions={
        <div className='flex flex-wrap items-center gap-2'>
          {create.can ? (
            <NewButton to='/suppliers/new' label={t('suppliers.newTitle')} />
          ) : null}
          <ListImportExport
            kind='partners'
            columns={exportColumns}
            rows={list.rows}
            canImport={importAccess.can}
            disabled={list.loading}
          />
        </div>
      }
    >
      <DataTable<SupplierRow>
        rowLink={(row) => (skeleton ? undefined : `/suppliers/${encodeURIComponent(row.original.id)}${location.search}`)}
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
