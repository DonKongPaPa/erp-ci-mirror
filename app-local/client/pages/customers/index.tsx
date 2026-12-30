import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useApiClient } from '@nocobase/app-client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import { DownloadIcon } from 'lucide-react';
import { useCallback, useMemo, useState, type ReactElement } from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { DataTable } from '#components/data-table';
import { downloadCsv, toCsv, type ExportColumn } from '#components/erp/list-import-export-csv';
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
import { RecordCard, RecordCardSkeleton } from '#components/erp/record-card';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';
import { StatusBadge } from '#components/status-badge';
import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';

import {
  CustomersClient,
  type CustomerListItem,
  type CustomerNarrowRow,
  type CustomerRow,
} from './client.js';
import { PersonSelectFilter } from '#components/erp/person-select';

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
  const viewContacts = useCan({ resource: CUSTOMERS_RESOURCE, action: 'viewContacts' });
  const create = useCan({ resource: CUSTOMERS_RESOURCE, action: 'create' });
  const update = useCan({ resource: CUSTOMERS_RESOURCE, action: 'update' });
  const orderView = useCan({ resource: SALES_ORDERS_RESOURCE, action: 'view' });
  // RS-CUS-008：行末「新增联系记录」按 #642 的口径（customerContactRecords.create）裁切。
  const contactCreate = useCan({ resource: CONTACT_RECORDS_RESOURCE, action: 'create' });
  const pending = view.isPending || viewContacts.isPending || orderView.isPending || contactCreate.isPending;
  // R-028 售后加片：只有 viewContacts 时走裁剪形状，不画被裁列、筛选与写入口。
  const narrow = !pending && !view.can && viewContacts.can;
  const canRead = view.can || viewContacts.can;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [contactCustomer, setContactCustomer] = useState<CustomerRow | null>(null);

  const list = useEntityList<CustomerListItem>({
    path: 'customers',
    filterKeys: narrow ? [] : CUSTOMERS_LIST_KEYS,
    searchable: true,
    enabled: canRead,
    pending,
  });
  // 复刻补齐第 2 条：筛选项沿用客户表单那本字典与人员选项，不新开端点。
  const dictionaries = useCustomerDictionaries(view.can, view.isPending);
  const applied = CUSTOMERS_LIST_KEYS.filter(
    (key) => Boolean(list.filters[key] ?? ''),
  ).length;
  const optionOf = (entries: readonly { code: string; name: string }[]) =>
    entries.map((entry) => ({ value: entry.code, label: entry.name }));
  const detailLink = useCallback(
    (customer: { readonly id: string }) =>
      `/customers/${encodeURIComponent(customer.id)}${location.search}`,
    [location.search],
  );

  const api = useApiClient();
  const client = useMemo(() => new CustomersClient(api), [api]);
  const [busyId, setBusyId] = useState<string | null>(null);
  /** RS-CUS-009：只发送被切换的那一个键；成功后回读列表，状态徽标随之变化。 */
  const setFlag = useCallback(
    async (
      customer: CustomerRow,
      patch: { readonly hiddenFromMall?: boolean; readonly isRecommended?: boolean },
    ) => {
      if (busyId !== null) return;
      setBusyId(customer.id);
      try {
        await client.update(customer.id, patch);
        list.reload();
      } finally {
        setBusyId(null);
      }
    },
    [busyId, client, list],
  );

  /** RS-CUS-006：导出当前列表的行，列与表格列同源；CSV 拼接走共用导出器。 */
  const exportCsv = useCallback(() => {
    if (!view.can) return;
    const columns: ExportColumn<CustomerRow>[] = [
      { key: 'code', label: t('erp.fields.code'), value: (row) => row.code },
      { key: 'name', label: t('erp.fields.name'), value: (row) => row.name },
      {
        key: 'primaryContact',
        label: t('customers.fields.primaryContact'),
        value: (row) => [row.primaryContact?.name, row.primaryContact?.phone,
          row.primaryContact?.title].filter(Boolean).join(' · '),
      },
      { key: 'salesperson', label: t('customers.fields.salesperson'), value: (row) => row.salesperson?.name ?? '' },
      { key: 'group', label: t('customers.fields.group'), value: (row) => row.group ?? '' },
      { key: 'source', label: t('customers.fields.source'), value: (row) => row.source ?? '' },
      { key: 'level', label: t('customers.fields.level'), value: (row) => row.level ?? '' },
      { key: 'followUpStatus', label: t('customers.fields.followUpStatus'), value: (row) => row.followUpStatus ?? '' },
      { key: 'lastContactAt', label: t('customers.fields.lastContactAt'), value: (row) => row.lastContactAt ?? '' },
      ...(orderView.can
        ? [{
            key: 'relatedOrderCount',
            label: t('customers.relatedOrders'),
            value: (row: CustomerRow) => String(row.relatedOrderCount ?? 0),
          }]
        : []),
    ];
    downloadCsv(`${t('customers.title')}.csv`, toCsv(columns, list.rows as readonly CustomerRow[]));
  }, [t, orderView.can, view.can, list.rows]);

  const fullColumns = useMemo<ColumnDef<CustomerRow>[]>(() => {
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
        cell: ({ row }) => (
          <span className='flex min-w-0 flex-wrap items-center gap-1'>
            <span className='min-w-0 truncate'>{row.original.name}</span>
            {row.original.hiddenFromMall ? (
              <StatusBadge size='sm'>{t('customers.hidden')}</StatusBadge>
            ) : null}
            {row.original.isRecommended ? (
              <StatusBadge size='sm'>{t('customers.recommended')}</StatusBadge>
            ) : null}
          </span>
        ),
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
              // RS-CUS-009：两项状态标记按 customers.update 裁切，只发被切换的键。
              update.can && {
                key: 'toggleHidden',
                label: t(row.original.hiddenFromMall
                  ? 'customers.actions.showInMall'
                  : 'customers.actions.hideFromMall'),
                disabled: busyId === row.original.id,
                onClick: () => void setFlag(row.original, {
                  hiddenFromMall: !row.original.hiddenFromMall,
                }),
              },
              update.can && {
                key: 'toggleRecommend',
                label: t(row.original.isRecommended
                  ? 'customers.actions.unrecommend'
                  : 'customers.actions.recommend'),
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
  }, [t, locale, orderView.can, update.can, contactCreate.can, detailLink, busyId, setFlag]);

  // R-028 售后加片：窄模式只画编码、名称、联系人与地址，不画销售员/分组/来源/等级/跟进/联系记录/订单/行末。
  const narrowColumns = useMemo<ColumnDef<CustomerNarrowRow>[]>(() => [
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
        <span className='min-w-0 truncate'>{row.original.name}</span>
      ),
    },
    {
      id: 'contacts',
      header: t('customers.contacts'),
      cell: ({ row }) =>
        row.original.contacts.length === 0 ? DASH : (
          <span className='flex min-w-0 flex-col'>
            {row.original.contacts.map((contact) => (
              <span key={`${contact.name}-${contact.email ?? contact.phone ?? contact.title ?? ''}`} className='flex min-w-0 flex-col'>
                <span className='wrap-anywhere'>{contact.name}</span>
                <span className='text-muted-foreground flex min-w-0 flex-wrap gap-x-1'>
                  {contact.title ? <span>{contact.title}</span> : null}
                  {contact.phone ? <span>{contact.phone}</span> : null}
                  {contact.email ? <span>{contact.email}</span> : null}
                </span>
              </span>
            ))}
          </span>
        ),
    },
    {
      id: 'addresses',
      header: t('customers.address.title'),
      cell: ({ row }) =>
        row.original.addresses.length === 0 ? DASH : (
          <span className='flex min-w-0 flex-col'>
            {row.original.addresses.map((address) => (
              <span key={address.address} className='wrap-anywhere'>
                {address.address}
              </span>
            ))}
          </span>
        ),
    },
  ], [t, detailLink]);

  const displayColumns = useMemo<ColumnDef<CustomerListItem>[]>(
    () => (narrow
      ? (narrowColumns as unknown as ColumnDef<CustomerListItem>[])
      : (fullColumns as unknown as ColumnDef<CustomerListItem>[])),
    [narrow, narrowColumns, fullColumns],
  );

  const skeleton = list.skeleton;
  return (
    <ListPage
      title={t('customers.title')}
      description={t('customers.description')}
      actions={
        view.can || create.can ? (
          <div className='flex items-center gap-2'>
            {view.can ? (
              <Button size='sm' variant='outline' onClick={exportCsv}>
                <DownloadIcon data-icon='inline-start' aria-hidden='true' />
                {t('customers.export')}
              </Button>
            ) : null}
            {create.can ? (
              <NewButton to='/customers/new' label={t('customers.newTitle')} />
            ) : null}
          </div>
        ) : undefined
      }
    >
      <DataTable<CustomerListItem>
        rowLink={(row) => (skeleton ? undefined : detailLink(row.original))}
        columns={
          skeleton
            ? skeletonColumns(
                displayColumns,
                (row) => t('erp.list.loadingRow', { row }),
                narrow ? false : (orderView.can || update.can || contactCreate.can),
              )
            : displayColumns
        }
        data={skeleton ? skeletonRows<CustomerListItem>(SKELETON_ROW_COUNT) : list.rows}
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
        renderCard={(row, card) => {
          if (skeleton) return <RecordCardSkeleton />;
          if (narrow) {
            const item = row.original as CustomerNarrowRow;
            const contact = item.contacts[0];
            return (
              <RecordCard
                to={detailLink(item)}
                title={item.name}
                fields={[
                  { label: t('erp.fields.code'), value: item.code },
                  {
                    label: t('customers.contacts'),
                    value: contact
                      ? [contact.name, contact.title, contact.phone, contact.email]
                        .filter(Boolean).join(' · ')
                      : DASH,
                  },
                  {
                    label: t('customers.address.title'),
                    value: item.addresses[0]?.address ?? DASH,
                  },
                ]}
              />
            );
          }
          const item = row.original as CustomerRow;
          return (
            <RecordCard
              to={detailLink(item)}
              title={item.name}
              status={
                item.followUpStatus === null ? undefined : (
                  <StatusBadge size='sm'>
                    {item.followUpStatus}
                  </StatusBadge>
                )
              }
              fields={[
                { label: t('erp.fields.code'), value: item.code },
                {
                  label: t('customers.fields.group'),
                  value: item.group ?? DASH,
                },
                {
                  label: t('customers.fields.lastContactAt'),
                  value:
                    item.lastContactAt === null
                      ? DASH
                      : formatDateTime(item.lastContactAt, locale),
                },
              ]}
              actions={card.actions}
            />
          );
        }}
        search={
          <ListSearch
            value={list.q}
            onSearch={list.setSearch}
            label={t('customers.searchLabel')}
          />
        }
        summary={<ResultCount count={list.total} />}
        toolbar={narrow ? undefined : () => (
          <FilterToggle
            expanded={filtersOpen}
            applied={applied}
            onClick={() => setFiltersOpen((open) => !open)}
          />
        )}
        filterPanel={
          narrow || !filtersOpen ? undefined : (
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
              <PersonSelectFilter
                label={t('customers.filters.salesperson')}
                value={list.filters.salesperson ?? ''}
                enabled={view.can}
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
          )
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
