import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import { useMemo, useState, type ReactElement } from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { DataTable } from '#components/data-table';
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
import { DateField } from '#components/erp/date-field';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';

import type { CustomerRow } from './client.js';
import { useCustomerDictionaries } from './dictionaries.js';
import { CUSTOMERS_LIST_KEYS, CUSTOMERS_RESOURCE } from './page-id.js';
import { CONTACT_RECORDS_RESOURCE } from '../contact-records/page-id.js';
import { ContactRecordsPanel } from '../contact-records/panel.js';
import { formatDateTime } from '../stock/format.js';
import { SALES_ORDERS_RESOURCE } from '../sales-orders/page-id.js';

const DASH = <span className='text-muted-foreground'>—</span>;

/** 客户列表（`/customers`）：没有类型与状态列；「关联订单」入口按 salesOrders.view 显隐。 */
export default function CustomersPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const location = useLocation();
  const view = useCan({ resource: CUSTOMERS_RESOURCE, action: 'view' });
  const create = useCan({ resource: CUSTOMERS_RESOURCE, action: 'create' });
  const update = useCan({ resource: CUSTOMERS_RESOURCE, action: 'update' });
  const orderView = useCan({ resource: SALES_ORDERS_RESOURCE, action: 'view' });
  // RS-CUS-008：行末「新增联系记录」按 #642 的口径（customerContactRecords.create）裁切。
  const contactCreate = useCan({ resource: CONTACT_RECORDS_RESOURCE, action: 'create' });
  const pending = view.isPending || orderView.isPending || contactCreate.isPending;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [contactCustomer, setContactCustomer] = useState<CustomerRow | null>(null);

  const list = useEntityList<CustomerRow>({
    path: 'customers',
    filterKeys: CUSTOMERS_LIST_KEYS,
    searchable: true,
    enabled: view.can,
    pending,
  });
  // 复刻补齐第 2 条：筛选项沿用客户表单那本字典与人员选项，不新开端点。
  const dictionaries = useCustomerDictionaries(view.can, view.isPending);
  const applied = CUSTOMERS_LIST_KEYS.filter(
    (key) => Boolean(list.filters[key] ?? ''),
  ).length;
  const optionOf = (entries: readonly { code: string; name: string }[]) =>
    entries.map((entry) => ({ value: entry.code, label: entry.name }));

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
          if (contact === null) return DASH;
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
        cell: ({ row }) => row.original.salesperson?.name ?? DASH,
      },
      {
        id: 'group',
        header: t('customers.fields.group'),
        cell: ({ row }) => row.original.group ?? DASH,
      },
      {
        id: 'source',
        header: t('customers.fields.source'),
        cell: ({ row }) => row.original.source ?? DASH,
      },
      {
        id: 'level',
        header: t('customers.fields.level'),
        cell: ({ row }) => row.original.level ?? DASH,
      },
      {
        id: 'followUpStatus',
        header: t('customers.fields.followUpStatus'),
        cell: ({ row }) => row.original.followUpStatus ?? DASH,
      },
      {
        id: 'lastContactAt',
        header: t('customers.fields.lastContactAt'),
        cell: ({ row }) => row.original.lastContactAt === null
          ? DASH
          : formatDateTime(row.original.lastContactAt, locale),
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
    if (update.can || contactCreate.can)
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
              contactCreate.can && {
                key: 'addContactRecord',
                label: t('customers.actions.addContactRecord'),
                onClick: () => setContactCustomer(row.original),
              },
            ]}
          />
        ),
      });
    return base;
  }, [t, locale, orderView.can, update.can, contactCreate.can, location.search]);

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
                orderView.can || update.can || contactCreate.can,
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
                label={t('customers.filters.source')}
                value={list.filters.sourceCode ?? ''}
                options={optionOf(dictionaries.replica.customer_source)}
                onChange={(value) => list.setFilter('sourceCode', value)}
              />
              <SelectFilter
                label={t('customers.filters.level')}
                value={list.filters.levelCode ?? ''}
                options={optionOf(dictionaries.replica.customer_level)}
                onChange={(value) => list.setFilter('levelCode', value)}
              />
              <SelectFilter
                label={t('customers.filters.group')}
                value={list.filters.group ?? ''}
                options={optionOf(dictionaries.groups)}
                onChange={(value) => list.setFilter('group', value)}
              />
              <SelectFilter
                label={t('customers.filters.followUpStatus')}
                value={list.filters.followUpStatusCode ?? ''}
                options={optionOf(dictionaries.replica.follow_up_status)}
                onChange={(value) => list.setFilter('followUpStatusCode', value)}
              />
              <div className='flex w-44 flex-col gap-1.5'>
                <span className='text-sm font-medium'>
                  {t('customers.filters.contactFrom')}
                </span>
                <DateField
                  ariaLabel={t('customers.filters.contactFrom')}
                  value={list.filters.contactFrom ?? ''}
                  onChange={(value) => list.setFilter('contactFrom', value)}
                />
              </div>
              <div className='flex w-44 flex-col gap-1.5'>
                <span className='text-sm font-medium'>
                  {t('customers.filters.contactTo')}
                </span>
                <DateField
                  ariaLabel={t('customers.filters.contactTo')}
                  value={list.filters.contactTo ?? ''}
                  onChange={(value) => list.setFilter('contactTo', value)}
                />
              </div>
              <SelectFilter
                label={t('customers.filters.salesperson')}
                value={list.filters.salesperson ?? ''}
                options={dictionaries.people.map((person) => ({
                  value: person.userId,
                  label: person.name ?? person.userId,
                }))}
                onChange={(value) => list.setFilter('salesperson', value)}
              />
              <div className='flex w-44 flex-col gap-1.5'>
                <span className='text-sm font-medium'>
                  {t('customers.filters.nextContactFrom')}
                </span>
                <DateField
                  ariaLabel={t('customers.filters.nextContactFrom')}
                  value={list.filters.nextContactFrom ?? ''}
                  onChange={(value) => list.setFilter('nextContactFrom', value)}
                />
              </div>
              <div className='flex w-44 flex-col gap-1.5'>
                <span className='text-sm font-medium'>
                  {t('customers.filters.nextContactTo')}
                </span>
                <DateField
                  ariaLabel={t('customers.filters.nextContactTo')}
                  value={list.filters.nextContactTo ?? ''}
                  onChange={(value) => list.setFilter('nextContactTo', value)}
                />
              </div>
            </FilterRow>
          ) : undefined
        }
      />
      <Dialog
        open={contactCustomer !== null}
        onOpenChange={(open) => {
          if (!open) setContactCustomer(null);
        }}
      >
        <DialogContent className='flex flex-col overflow-hidden sm:max-w-2xl'>
          <DialogHeader className='shrink-0'>
            <DialogTitle>{t('customers.actions.addContactRecord')}</DialogTitle>
            <DialogDescription>
              {t('customers.actions.addContactRecordDescription')}
            </DialogDescription>
          </DialogHeader>
          <div className='-mx-6 min-h-0 flex-1 overflow-y-auto px-6'>
            {contactCustomer === null ? null : (
              <ContactRecordsPanel
                customerId={contactCustomer.id}
                canCreate={contactCreate.can}
                // 列表已有「联系记录」列：保存成功后回读一次，最近联系时间随之刷新。
                onCreated={list.reload}
              />
            )}
          </div>
        </DialogContent>
      </Dialog>
      <Outlet />
    </ListPage>
  );
}
