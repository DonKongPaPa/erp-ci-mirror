import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import { useMemo, type ReactElement } from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { DataTable } from '#components/data-table';
import {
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
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';

import type { CustomerRow } from './client.js';
import { CUSTOMERS_RESOURCE } from './page-id.js';
import { SALES_ORDERS_RESOURCE } from '../sales-orders/page-id.js';

/** 客户列表（`/customers`）：没有类型与状态列；「关联订单」入口按 salesOrders.view 显隐。 */
export default function CustomersPage(): ReactElement {
  const { t } = useTranslation();
  const location = useLocation();
  const view = useCan({ resource: CUSTOMERS_RESOURCE, action: 'view' });
  const create = useCan({ resource: CUSTOMERS_RESOURCE, action: 'create' });
  const update = useCan({ resource: CUSTOMERS_RESOURCE, action: 'update' });
  const orderView = useCan({ resource: SALES_ORDERS_RESOURCE, action: 'view' });
  const pending = view.isPending || orderView.isPending;

  const list = useEntityList<CustomerRow>({
    path: 'customers',
    searchable: true,
    enabled: view.can,
    pending,
  });
  const columns = useMemo<ColumnDef<CustomerRow>[]>(() => {
    const detailLink = (customer: CustomerRow) =>
      `/customers/${encodeURIComponent(customer.id)}${location.search}`;
    const base: ColumnDef<CustomerRow>[] = [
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
        header: t('customers.fields.primaryContact'),
        cell: ({ row }) => {
          const contact = row.original.primaryContact;
          if (contact === null) return <span className='text-muted-foreground'>—</span>;
          return (
            <span className='flex min-w-0 flex-col'>
              <span className='wrap-anywhere'>{contact.name}</span>
              <span className='text-muted-foreground wrap-anywhere'>
                {[contact.phone, contact.title].filter(Boolean).join(' · ') || '—'}
              </span>
            </span>
          );
        },
      },
      {
        id: 'salesperson',
        header: t('customers.fields.salesperson'),
        cell: ({ row }) => row.original.salesperson?.name ?? (
          <span className='text-muted-foreground'>—</span>
        ),
      },
      {
        id: 'group',
        header: t('customers.fields.group'),
        cell: ({ row }) => row.original.group ?? (
          <span className='text-muted-foreground'>—</span>
        ),
      },
    ];
    // 没有销售订单读权限时连按钮和订单数都不画；直接敲地址仍由目标页回 403。
    if (orderView.can)
      base.push({
        id: 'relatedOrders',
        header: t('customers.relatedOrders'),
        cell: ({ row }) => (
          <Link
            to={`/sales-orders?customerId=${encodeURIComponent(row.original.id)}`}
          >
            {t('customers.relatedOrdersCount', {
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
        cell: ({ row }: CellContext<CustomerRow, unknown>) => (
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
      title={t('customers.title')}
      description={t('customers.description')}
      actions={
        create.can ? (
          <NewButton to='/customers/new' label={t('customers.newTitle')} />
        ) : undefined
      }
    >
      <DataTable<CustomerRow>
        columns={
          skeleton
            ? skeletonColumns(
                columns,
                (row) => t('erp.list.loadingRow', { row }),
                orderView.can || update.can,
              )
            : columns
        }
        data={skeleton ? skeletonRows<CustomerRow>(SKELETON_ROW_COUNT) : list.rows}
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
        emptyMessage={t('customers.empty')}
        search={
          <ListSearch
            value={list.q}
            onSearch={list.setSearch}
            label={t('customers.searchLabel')}
          />
        }
        summary={<ResultCount count={list.total} />}
      />
      <Outlet />
    </ListPage>
  );
}
