import { useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useEffect, useMemo, useState, type ReactElement } from 'react';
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
import { dictChoices, useDictEntries } from '#components/erp/options';
import { PersonSelectFilter } from '#components/erp/person-select';
import { Input } from '#components/ui/input';
import { PartnerFilter } from '#components/erp/partner-filter';
import { RecordCard, RecordCardSkeleton } from '#components/erp/record-card';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';
import type { EntityPage } from '#components/erp/list-state';

import { DateFilter } from '../orders/fields.js';
import { formatAmount } from '../orders/model.js';
import { FinanceClient, type FinanceRecord, type SupplierOption } from './client.js';
import { Dash, FinanceStatusBadge } from './fields.js';
import type { FinanceKind } from './kinds.js';

/** 列表：一个搜索框，点「筛选」展开状态、供应商、类型与支出/到票日期。 */
export function FinanceListPage({
  kind,
}: {
  readonly kind: FinanceKind;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const location = useLocation();
  const client = useMemo(() => new FinanceClient(api), [api]);
  const view = useCan({ resource: kind.resource, action: 'view' });
  const create = useCan({ resource: kind.resource, action: 'create' });
  const update = useCan({ resource: kind.resource, action: 'update' });
  const voiding = useCan({ resource: kind.resource, action: 'void' });
  const dictView = useCan({
    resource: { type: 'composite', id: 'bizDict' },
    action: 'view',
  });
  const types = useDictEntries(kind.typeDict, dictView.can);
  const funds = useDictEntries('fund_account', dictView.can);
  const projects = useDictEntries('project', dictView.can);
  const [suppliers, setSuppliers] = useState<readonly SupplierOption[]>([]);

  useEffect(() => {
    if (!view.can) return;
    const controller = new AbortController();
    void client
      .supplierOptions()
      .then((page: EntityPage<SupplierOption>) => {
        if (!controller.signal.aborted) setSuppliers(page.items);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [client, view.can]);

  const list = useEntityList<FinanceRecord>({
    path: kind.api,
    filterKeys: ['status', 'supplierId', 'type', 'fundAccountCode', 'handlerUserId', 'initiatorUserId', 'projectCode', 'currencyCode', 'from', 'to'],
    enabled: view.can,
    pending: view.isPending,
  });
  const [expanded, setExpanded] = useState(false);
  const applied = [
    list.filters.status,
    list.filters.supplierId,
    list.filters.type,
    list.filters.fundAccountCode,
    list.filters.handlerUserId,
    list.filters.initiatorUserId,
    list.filters.projectCode,
    list.filters.currencyCode,
    list.filters.from,
    list.filters.to,
  ].filter(Boolean).length;
  const showFilters = expanded || applied > 0;
  const writable = update.can || voiding.can;

  const columns = useMemo<ColumnDef<FinanceRecord>[]>(() => {
    const search = location.search;
    const to = (record: FinanceRecord, ...segments: string[]) => ({
      pathname: [`${kind.base}/${encodeURIComponent(record.id)}`, ...segments].join('/'),
      search,
    });
    const cols: ColumnDef<FinanceRecord>[] = [
      {
        id: 'docNo',
        header: t(`finance.${kind.docNoLabel}`),
        cell: ({ row }) => (
          <RecordLink to={to(row.original)}>{row.original.docNo}</RecordLink>
        ),
      },
      {
        id: 'date',
        header: t(kind.id === 'expense' ? 'finance.expenseDate' : 'finance.invoiceDate'),
        cell: ({ row }) => row.original.expenseDate ?? row.original.invoiceDate ?? <Dash />,
      },
      {
        id: 'supplier',
        header: t('finance.supplier'),
        cell: ({ row }) => row.original.supplier?.name ?? row.original.payeeName ?? <Dash />,
      },
      ...(kind.id === 'invoice' ? [
        {
          id: 'issuerName',
          header: t('finance.issuerName'),
          cell: ({ row }: { row: { original: FinanceRecord } }) => row.original.issuerName ?? <Dash />,
        },
        {
          id: 'invoiceNo',
          header: t('finance.invoiceNo'),
          cell: ({ row }: { row: { original: FinanceRecord } }) => row.original.invoiceNo ?? <Dash />,
        },
      ] as ColumnDef<FinanceRecord>[] : []),
      {
        id: 'type',
        header: t(kind.id === 'expense' ? 'finance.expenseType' : 'finance.invoiceType'),
        cell: ({ row }) =>
          row.original.expenseTypeLabel ?? row.original.invoiceTypeLabel ?? <Dash />,
      },
      ...(kind.id === 'expense' ? [{
        id: 'fundAccount',
        header: t('finance.fundAccount'),
        cell: ({ row }: { row: { original: FinanceRecord } }) => row.original.fundAccountLabel ?? <Dash />,
      }] as ColumnDef<FinanceRecord>[] : []),
      {
        id: 'handler',
        header: t('finance.handler'),
        cell: ({ row }) => row.original.handler?.name ?? <Dash />,
      },
      {
        id: 'project',
        header: t('finance.project'),
        cell: ({ row }) => row.original.projectLabel ?? <Dash />,
      },
      {
        id: 'currency',
        header: t('finance.currency'),
        cell: ({ row }) => row.original.currencyCode ?? <Dash />,
      },
      {
        id: 'totalAmount',
        header: () => <span className='block text-right'>{t('finance.totalAmount')}</span>,
        cell: ({ row }) => (
          <span className='tabular-nums text-right'>
            {typeof row.original.totalAmount === 'number'
              ? formatAmount(row.original.totalAmount, locale)
              : ''}
          </span>
        ),
      },
      {
        // RS-FIN-001：本币总金额。R-065:543 定「不做多币种，只在单据留币种列」，
        // currencyCode 为 null 即本币、不换算（迁移 202611300011 注释）；既然没有汇率表，
        // 本币总金额与总金额同值，这里只读同一列、不做换算。
        id: 'localTotalAmount',
        header: () => <span className='block text-right'>{t('finance.localTotalAmount')}</span>,
        cell: ({ row }) => (
          <span className='tabular-nums text-right'>
            {typeof row.original.totalAmount === 'number'
              ? formatAmount(row.original.totalAmount, locale)
              : ''}
          </span>
        ),
      },
      {
        id: 'remark',
        header: t('erp.fields.note'),
        cell: ({ row }) => row.original.remark || <Dash />,
      },
      {
        id: 'status',
        header: t('erp.fields.status'),
        cell: ({ row }) => <FinanceStatusBadge record={row.original} />,
      },
    ];
    if (writable)
      cols.push({
        id: 'actions',
        header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
        cell: ({ row }) => {
          const record = row.original;
          return (
            <RowActions
              label={t('erp.fields.actionsFor', { name: record.docNo })}
              actions={[
                record.status === 'draft' && update.can
                  ? { key: 'edit', label: t('erp.actions.edit'), render: <Link to={to(record, 'edit')} /> }
                  : null,
              ]}
            />
          );
        },
      });
    return cols;
  }, [t, locale, kind, location.search, writable, update.can]);

  return (
    <ListPage
      title={t(`navigation.${kind.l}`)}
      description={t(`${kind.l}.description`)}
      actions={
        create.can ? (
          <NewButton to={`${kind.base}/new${location.search}`} label={t(`${kind.l}.newTitle`)} />
        ) : undefined
      }
    >
      <DataTable<FinanceRecord>
        rowLink={(row) => (list.skeleton ? undefined : `${kind.base}/${encodeURIComponent(row.original.id)}${location.search}`)}
        columns={
          list.skeleton
            ? skeletonColumns(columns, (row) => t('erp.list.loadingRow', { row }), writable)
            : columns
        }
        data={list.skeleton ? skeletonRows<FinanceRecord>(SKELETON_ROW_COUNT) : list.rows}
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
        onClearFilters={list.clearFilters}
        filtered={list.filtered}
        pagination={!list.skeleton}
        showSelectedCount={false}
        emptyMessage={t(`${kind.l}.empty`)}
        renderCard={(row, card) =>
          list.skeleton ? (
            <RecordCardSkeleton />
          ) : (
            <RecordCard
              to={{
                pathname: `${kind.base}/${encodeURIComponent(row.original.id)}`,
                search: location.search,
              }}
              title={row.original.docNo}
              status={<FinanceStatusBadge record={row.original} />}
              fields={[
                {
                  label: t('finance.payeeName'),
                  value:
                    row.original.supplier?.name ??
                    row.original.payeeName ?? <Dash />,
                },
                {
                  label: t('finance.totalAmount'),
                  value:
                    typeof row.original.totalAmount === 'number' ? (
                      <span className='tabular-nums'>
                        {formatAmount(row.original.totalAmount, locale)}
                      </span>
                    ) : (
                      <Dash />
                    ),
                },
              ]}
              actions={card.actions}
            />
          )
        }
        search={
          <ListSearch value={list.q} onSearch={list.setSearch} label={t(`${kind.l}.searchLabel`)} />
        }
        toolbar={() => (
          <>
            <FilterToggle expanded={showFilters} applied={applied} onClick={() => setExpanded(!showFilters)} />
            <ResultCount count={list.total} />
          </>
        )}
        filterPanel={
          showFilters ? (
            <FilterRow>
              <SelectFilter
                label={t('erp.fields.status')}
                value={list.filters.status ?? ''}
                options={[
                  { value: 'draft', label: t('finance.status.draft') },
                  { value: 'confirmed', label: t('finance.status.confirmed') },
                  { value: 'void', label: t('finance.status.void') },
                ]}
                onChange={(value) => list.setFilter('status', value)}
              />
              <PartnerFilter
                kind='supplier'
                label={t('finance.supplier')}
                value={list.filters.supplierId ?? ''}
                options={suppliers.map((one) => ({ value: one.id, label: one.name }))}
                onChange={(value) => list.setFilter('supplierId', value)}
              />
              <SelectFilter
                label={t(kind.id === 'expense' ? 'finance.expenseType' : 'finance.invoiceType')}
                value={list.filters.type ?? ''}
                options={dictChoices(types.items)}
                onChange={(value) => list.setFilter('type', value)}
              />
              {kind.id === 'expense' ? (
                <SelectFilter
                  label={t('finance.fundAccount')}
                  value={list.filters.fundAccountCode ?? ''}
                  options={dictChoices(funds.items)}
                  onChange={(value) => list.setFilter('fundAccountCode', value)}
                />
              ) : null}
              <PersonSelectFilter
                label={t('finance.handler')}
                value={list.filters.handlerUserId ?? ''}
                enabled={dictView.can}
                onChange={(value) => list.setFilter('handlerUserId', value)}
              />
              <PersonSelectFilter
                label={t('finance.initiator')}
                value={list.filters.initiatorUserId ?? ''}
                enabled={dictView.can}
                onChange={(value) => list.setFilter('initiatorUserId', value)}
              />
              <SelectFilter
                label={t('finance.project')}
                value={list.filters.projectCode ?? ''}
                options={dictChoices(projects.items)}
                onChange={(value) => list.setFilter('projectCode', value)}
              />
              <div className='flex w-48 flex-col gap-1.5'>
                <span className='text-sm font-medium'>{t('finance.currency')}</span>
                <Input
                  aria-label={t('finance.currency')}
                  value={list.filters.currencyCode ?? ''}
                  onChange={(event) => list.setFilter('currencyCode', event.target.value)}
                />
              </div>
              <DateFilter
                label={t('finance.dateFrom')}
                value={list.filters.from ?? ''}
                onChange={(iso) => list.setFilter('from', iso)}
              />
              <DateFilter
                label={t('finance.dateTo')}
                value={list.filters.to ?? ''}
                end
                onChange={(iso) => list.setFilter('to', iso)}
              />
            </FilterRow>
          ) : undefined
        }
      />
      <Outlet />
    </ListPage>
  );
}
