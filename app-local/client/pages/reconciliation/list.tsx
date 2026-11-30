import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef, Row } from '@tanstack/react-table';
import { useMemo, useState, type ReactElement } from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { DataTable } from '#components/data-table';
import {
  FilterRow, FilterToggle, ListPage, ListSearch, NewButton, ResultCount, SelectFilter,
} from '#components/erp/list-page';
import { SKELETON_ROW_COUNT, skeletonColumns, skeletonRows } from '#components/erp/list-skeleton';
import { dictChoices, personChoices, useDictEntries, usePersonOptions } from '#components/erp/options';
import { useEntityList } from '#components/erp/list-state';
import { Input } from '#components/ui/input';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';

import { DateFilter } from '../orders/fields.js';
import { formatAmount } from '../orders/model.js';
import type { PartnerRef } from './client.js';
import { Dash, DocStatusBadge, ReconStatusBadge } from './fields.js';
import type { ReconciliationKind } from './kinds.js';

interface ListRow {
  readonly id: string;
  readonly docNo: string;
  readonly date?: string;
  readonly reconDate?: string;
  readonly customer?: PartnerRef | null;
  readonly supplier?: PartnerRef | null;
  readonly typeLabel?: string | null;
  readonly fundAccountLabel?: string | null;
  readonly projectLabel?: string | null;
  readonly currencyCode?: string | null;
  readonly handler?: { readonly userId: string; readonly name: string } | null;
  readonly reconStatus?: 'unsettled' | 'partial' | 'settled';
  readonly sourceDocNos?: readonly string[];
  readonly incomeStatus?: 'unsettled' | 'partial' | 'settled';
  readonly paidStatus?: 'unsettled' | 'partial' | 'settled';
  readonly invoiceStatus?: 'unsettled' | 'partial' | 'settled';
  readonly totalAmount?: number;
  readonly periodAmount?: number;
  readonly status: string;
}

/** 列表回包带往来单位的窄引用（只有 id/code/name）：列与卡片直接读名称，不必点进详情。 */
function partnerNameOf(kind: ReconciliationKind, record: ListRow): string {
  if (kind.group !== 'recon') return record.customer?.name ?? '';
  return kind.id === 'receivable' ? record.customer?.name ?? '' : record.supplier?.name ?? '';
}

/** 四张财务单的列表：同构列、状态筛选与日期区间；没有写权限就没有新建与行操作。 */
export function ReconciliationListPage({ kind }: {
  readonly kind: ReconciliationKind;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const location = useLocation();
  const view = useCan({ resource: kind.resource, action: 'view' });
  const create = useCan({ resource: kind.resource, action: 'create' });
  const update = useCan({ resource: kind.resource, action: 'update' });
  const voiding = useCan({ resource: kind.resource, action: 'void' });
  const dictView = useCan({ resource: { type: 'composite', id: 'bizDict' }, action: 'view' });
  const optionsView = useCan({ resource: { type: 'composite', id: 'bizOptions' }, action: 'view' });
  const funds = useDictEntries('fund_account', dictView.can);
  const projects = useDictEntries('project', dictView.can);
  const people = usePersonOptions(optionsView.can);
  const list = useEntityList<ListRow>({
    path: kind.api,
    filterKeys: ['status', 'partnerId', 'type', 'fundAccountCode', 'handlerUserId', 'projectCode', 'currencyCode', 'from', 'to'],
    enabled: view.can,
    pending: view.isPending,
  });
  const [expanded, setExpanded] = useFilterExpanded(list);
  const applied = [list.filters.status, list.filters.partnerId, list.filters.type,
    list.filters.fundAccountCode, list.filters.handlerUserId, list.filters.projectCode,
    list.filters.currencyCode, list.filters.from, list.filters.to].filter(Boolean).length;
  const showFilters = expanded || applied > 0;
  const writable = update.can || voiding.can;

  const columns = useMemo<ColumnDef<ListRow>[]>(() => {
    const search = location.search;
    const to = (record: ListRow, ...segments: string[]) => ({
      pathname: [`${kind.base}/${encodeURIComponent(record.id)}`, ...segments].join('/'),
      search,
    });
    const cols: ColumnDef<ListRow>[] = [
      {
        id: 'docNo', header: t('reconciliation.docNo'),
        cell: ({ row }) => <RecordLink to={to(row.original)}>{row.original.docNo}</RecordLink>,
      },
      {
        id: 'date', header: t(kind.group === 'recon' ? 'reconciliation.reconDate' : 'reconciliation.date'),
        cell: ({ row }) => row.original.reconDate ?? row.original.date ?? <Dash />,
      },
      {
        id: 'partner', header: t(kind.group === 'recon' && kind.id === 'receivable'
          ? 'reconciliation.customer' : kind.group === 'recon' ? 'reconciliation.supplier' : 'reconciliation.customer'),
        cell: ({ row }) => partnerNameOf(kind, row.original) || <Dash />,
      },
      {
        id: 'amount',
        header: () => (
          <span className='block text-right'>
            {t(kind.group === 'recon' ? 'reconciliation.periodAmount' : 'reconciliation.totalAmount')}
          </span>
        ),
        cell: ({ row }) => {
          const value = row.original.reconDate ? row.original.periodAmount : row.original.totalAmount;
          return (
            <span className='tabular-nums text-right'>
              {typeof value === 'number' ? formatAmount(value, locale) : <Dash />}
            </span>
          );
        },
      },
      ...(kind.group === 'doc' && kind.id === 'income' ? [{
        id: 'fundAccount', header: t('finance.fundAccount'),
        cell: ({ row }: { row: { original: ListRow } }) => row.original.fundAccountLabel ?? <Dash />,
      }] as ColumnDef<ListRow>[] : []),
      ...(kind.group === 'doc' ? [
        {
          id: 'handler', header: t('finance.handler'),
          cell: ({ row }: { row: { original: ListRow } }) => row.original.handler?.name ?? <Dash />,
        },
        {
          id: 'project', header: t('finance.project'),
          cell: ({ row }: { row: { original: ListRow } }) => row.original.projectLabel ?? <Dash />,
        },
        {
          id: 'currency', header: t('finance.currency'),
          cell: ({ row }: { row: { original: ListRow } }) => row.original.currencyCode ?? <Dash />,
        },
      ] as ColumnDef<ListRow>[] : []),
      {
        id: 'status', header: t('erp.fields.status'),
        cell: ({ row }) => <DocStatusBadge status={row.original.status} />,
      },
    ];
    if (kind.group === 'recon')
      cols.push(
        {
          id: 'sourceDocNos', header: t('reconciliation.sourceDocNos'),
          cell: ({ row }) => row.original.sourceDocNos?.join(' / ') || <Dash />,
        },
        {
          id: kind.id === 'receivable' ? 'incomeStatus' : 'paidStatus',
          header: t(kind.id === 'receivable' ? 'reconciliation.incomeStatus' : 'reconciliation.paidStatus'),
          cell: ({ row }) => {
            const status = kind.id === 'receivable' ? row.original.incomeStatus : row.original.paidStatus;
            return status ? <ReconStatusBadge status={status} /> : <Dash />;
          },
        },
        {
          id: 'invoiceStatus', header: t('reconciliation.invoiceStatus'),
          cell: ({ row }) => row.original.invoiceStatus
            ? <ReconStatusBadge status={row.original.invoiceStatus} /> : <Dash />,
        },
      );
    if (writable)
      cols.push({
        id: 'actions', header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
        cell: ({ row }) => (
          <RowActions
            label={t('erp.fields.actionsFor', { name: row.original.docNo })}
            actions={[
              row.original.status === 'draft' && update.can
                ? { key: 'edit', label: t('erp.actions.edit'), render: <Link to={to(row.original, 'edit')} /> }
                : null,
            ]}
          />
        ),
      });
    return cols;
  }, [t, locale, kind, location.search, writable, update.can]);

  const to = (record: ListRow) => ({
    pathname: `${kind.base}/${encodeURIComponent(record.id)}`,
    search: location.search,
  });
  const renderCard = (row: Row<ListRow>) => {
    const record = row.original;
    const value = record.reconDate ? record.periodAmount : record.totalAmount;
    return (
      <article aria-label={record.docNo} className='flex flex-col gap-1 text-sm'>
        <RecordLink to={to(record)}>{record.docNo}</RecordLink>
        <span className='text-muted-foreground'>
          {record.reconDate ?? record.date ?? <Dash />}
        </span>
        <span>{partnerNameOf(kind, record) || <Dash />}</span>
        <span className='tabular-nums text-right'>
          {typeof value === 'number' ? formatAmount(value, locale) : <Dash />}
        </span>
        <DocStatusBadge status={record.status} />
        {kind.group === 'recon' && record.reconStatus ? (
          <ReconStatusBadge status={record.reconStatus} />
        ) : null}
      </article>
    );
  };
  const labels: Readonly<Record<string, string>> = {
    docNo: t('reconciliation.docNo'),
    date: t(kind.group === 'recon' ? 'reconciliation.reconDate' : 'reconciliation.date'),
    partner: t(kind.group === 'recon' && kind.id === 'receivable'
      ? 'reconciliation.customer' : kind.group === 'recon' ? 'reconciliation.supplier' : 'reconciliation.customer'),
    amount: t(kind.group === 'recon' ? 'reconciliation.periodAmount' : 'reconciliation.totalAmount'),
    fundAccount: t('finance.fundAccount'),
    handler: t('finance.handler'),
    project: t('finance.project'),
    currency: t('finance.currency'),
    status: t('erp.fields.status'),
    reconStatus: t('reconciliation.reconStatus'),
  };

  return (
    <ListPage
      title={t(`navigation.${kind.l}`)}
      description={t(`${kind.l}.description`)}
      actions={create.can
        ? <NewButton to={`${kind.base}/new${location.search}`} label={t(`${kind.l}.newTitle`)} />
        : undefined}
    >
      <DataTable<ListRow>
        columns={list.skeleton ? skeletonColumns(columns, (row) => t('erp.list.loadingRow', { row }), writable) : columns}
        data={list.skeleton ? skeletonRows<ListRow>(SKELETON_ROW_COUNT) : list.rows}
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
        emptyMessage={`${t(`${kind.l}.empty`)} ${t(`${kind.l}.emptyHint`)}`}
        emptyAction={create.can
          ? <NewButton to={`${kind.base}/new${location.search}`} label={t(`${kind.l}.newTitle`)} />
          : undefined}
        renderCard={list.skeleton ? undefined : renderCard}
        getColumnLabel={(column) => labels[column.id] ?? column.id}
        search={<ListSearch value={list.q} onSearch={list.setSearch} label={t(`${kind.l}.searchLabel`)} />}
        toolbar={() => (
          <>
            <FilterToggle expanded={showFilters} applied={applied} onClick={() => setExpanded(!showFilters)} />
            <ResultCount count={list.total} />
          </>
        )}
        filterPanel={showFilters ? (
          <FilterRow>
            <SelectFilter
              label={t('erp.fields.status')}
              value={list.filters.status ?? ''}
              options={[
                { value: 'draft', label: t('reconciliation.status.draft') },
                { value: 'confirmed', label: t('reconciliation.status.confirmed') },
                { value: 'void', label: t('reconciliation.status.void') },
              ]}
              onChange={(value) => list.setFilter('status', value)}
            />
            <SelectFilter
              label={t('reconciliation.reconStatus')}
              value={list.filters.type ?? ''}
              options={[
                { value: 'unsettled', label: t('reconciliation.reconStatusValues.unsettled') },
                { value: 'partial', label: t('reconciliation.reconStatusValues.partial') },
                { value: 'settled', label: t('reconciliation.reconStatusValues.settled') },
              ]}
              onChange={(value) => list.setFilter('type', value)}
            />
            {kind.group === 'doc' && kind.id === 'income' ? (
              <SelectFilter label={t('finance.fundAccount')} value={list.filters.fundAccountCode ?? ''}
                options={dictChoices(funds.items)}
                onChange={(value) => list.setFilter('fundAccountCode', value)} />
            ) : null}
            {kind.group === 'doc' ? (
              <>
                <SelectFilter label={t('finance.handler')} value={list.filters.handlerUserId ?? ''}
                  options={personChoices(people.items)}
                  onChange={(value) => list.setFilter('handlerUserId', value)} />
                <SelectFilter label={t('finance.project')} value={list.filters.projectCode ?? ''}
                  options={dictChoices(projects.items)}
                  onChange={(value) => list.setFilter('projectCode', value)} />
                <div className='flex w-48 flex-col gap-1.5'>
                  <span className='text-sm font-medium'>{t('finance.currency')}</span>
                  <Input aria-label={t('finance.currency')} value={list.filters.currencyCode ?? ''}
                    onChange={(event) => list.setFilter('currencyCode', event.target.value)} />
                </div>
              </>
            ) : null}
            <DateFilter label={t('reconciliation.dateFrom')} value={list.filters.from ?? ''}
              onChange={(iso) => list.setFilter('from', iso)} />
            <DateFilter label={t('reconciliation.dateTo')} value={list.filters.to ?? ''} end
              onChange={(iso) => list.setFilter('to', iso)} />
          </FilterRow>
        ) : undefined}
      />
      <Outlet />
    </ListPage>
  );
}

/** 筛选面板的展开状态留在列表实例上。 */
function useFilterExpanded(_list: unknown): [boolean, (value: boolean) => void] {
  const [expanded, setExpanded] = useState(false);
  return [expanded, setExpanded];
}
