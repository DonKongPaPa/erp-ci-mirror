import {
  resolveAssetUrl,
  useApiClient,
  useToaster,
} from '@nocobase/app-client';
import { useLocale } from '@nocobase/i18n/client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import { useMemo, useState, type ReactElement } from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { DataTable } from '#components/data-table';
import { ImportFileButton } from '#components/erp/import-file-button';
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
import { errorText } from '#components/erp/messages';
import { dictChoices, useDictEntries, useOptionPage } from '#components/erp/options';
import { PartnerFilter } from '#components/erp/partner-filter';
import { useEntityList } from '#components/erp/list-state';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';

import { useReferencePage, type PartnerOption } from '../orders/reference.js';
import type { Quotation } from './client.js';
import { DayFilter, ExpiredBadge, QuotationStatusBadge } from './fields.js';
import { formatAmount } from './model.js';
import { QUOTATIONS_RESOURCE } from './page-id.js';

/** 整单导入的试运行/确认报告：只回计数与行级问题，不把文件内容带回来。 */
interface ImportReport {
  readonly errorCount: number;
  readonly wouldCreate: number;
  readonly issues: readonly { readonly row: number; readonly message: string }[];
}

/**
 * 报价单列表（R-022 波 2）：列表端点支持的筛选是状态、客户、项目、有效期至与关键字，
 * 没有创建时间参数。已过期的行由服务端的 `expired` 标记出来，页面不自己比日期。
 */
export default function QuotationListPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const location = useLocation();
  const view = useCan({ resource: QUOTATIONS_RESOURCE, action: 'view' });
  const create = useCan({ resource: QUOTATIONS_RESOURCE, action: 'create' });
  const update = useCan({ resource: QUOTATIONS_RESOURCE, action: 'update' });
  const [importing, setImporting] = useState(false);
  const customerView = useCan({
    resource: { type: 'composite', id: 'customers' },
    action: 'view',
  });
  const dictView = useCan({
    resource: { type: 'composite', id: 'bizDict' },
    action: 'view',
  });
  const list = useEntityList<Quotation>({
    path: 'quotations',
    filterKeys: [
      'customerId', 'projectCode', 'status', 'validFrom', 'validTo',
      'handlerUserId', 'itemId', 'settlementCode',
    ],
    enabled: view.can,
    pending: view.isPending,
  });
  const customers = useReferencePage<PartnerOption>(
    'customers/options',
    customerView.can,
  );
  const projects = useDictEntries('project', dictView.can);
  const settlements = useDictEntries('settlement', dictView.can);
  const people = useOptionPage<{ readonly userId: string; readonly name: string | null }>(
    'person-options', view.can, 20,
  );
  const items = useOptionPage<{
    readonly id: string; readonly code?: string; readonly name?: string;
  }>('items', view.can);
  const [expanded, setExpanded] = useState(false);
  const applied = [
    list.filters.status,
    list.filters.customerId,
    list.filters.projectCode,
    list.filters.validFrom,
    list.filters.validTo,
    list.filters.handlerUserId,
    list.filters.itemId,
    list.filters.settlementCode,
  ].filter(Boolean).length;
  const showFilters = expanded || applied > 0;

  const columns = useMemo<ColumnDef<Quotation>[]>(() => {
    const search = location.search;
    const to = (quotation: Quotation, ...segments: string[]) => ({
      pathname: ['/quotations', encodeURIComponent(quotation.id), ...segments].join('/'),
      search,
    });
    return [
      {
        id: 'docNo',
        header: t('quotations.fields.docNo'),
        cell: ({ row }) => (
          <RecordLink to={to(row.original)}>{row.original.docNo}</RecordLink>
        ),
      },
      {
        id: 'customer',
        header: t('quotations.fields.customer'),
        cell: ({ row }) =>
          row.original.customer ? (
            <span className='flex min-w-0 flex-col'>
              <span className='font-medium tabular-nums'>
                {row.original.customer.code}
              </span>
              <span className='wrap-anywhere'>{row.original.customer.name}</span>
            </span>
          ) : null,
      },
      {
        id: 'itemSummary',
        header: t('quotations.fields.itemSummary'),
        cell: ({ row }) => {
          const items = row.original.itemSummary ?? [];
          if (items.length === 0) return <span className='text-muted-foreground'>—</span>;
          const shown = items.slice(0, 2).map((item) => item.name).join('、');
          const extra = items.length > 2 ? ` +${items.length - 2}` : '';
          return <span className='wrap-anywhere'>{shown}{extra}</span>;
        },
      },
      {
        id: 'quoteDate',
        header: t('quotations.fields.quoteDate'),
        cell: ({ row }) => <span className='tabular-nums'>{row.original.quoteDate}</span>,
      },
      {
        id: 'validUntil',
        header: t('quotations.fields.validUntil'),
        cell: ({ row }) => (
          <span className='flex flex-wrap items-center gap-2'>
            <span className='tabular-nums'>{row.original.validUntil ?? '—'}</span>
            {row.original.expired ? <ExpiredBadge /> : null}
          </span>
        ),
      },
      {
        id: 'taxIncludedTotal',
        header: t('quotations.fields.taxIncludedTotal'),
        cell: ({ row }) =>
          row.original.taxIncludedTotal === null ? null : (
            <span className='tabular-nums'>
              {formatAmount(row.original.taxIncludedTotal, locale)}
            </span>
          ),
      },
      {
        id: 'payableTotal',
        header: t('quotations.fields.payableTotal'),
        cell: ({ row }) =>
          row.original.payableTotal === null ? null : (
            <span className='tabular-nums'>
              {formatAmount(row.original.payableTotal, locale)}
            </span>
          ),
      },
      {
        id: 'remark',
        header: t('quotations.fields.remark'),
        cell: ({ row }) => row.original.remark ?? <span className='text-muted-foreground'>—</span>,
      },
      {
        id: 'status',
        header: t('erp.fields.status'),
        cell: ({ row }) => <QuotationStatusBadge status={row.original.status} />,
      },
      ...(update.can
        ? [
            {
              id: 'actions',
              header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
              cell: ({ row }: CellContext<Quotation, unknown>) => {
                const quotation = row.original;
                return (
                  <RowActions
                    label={t('quotations.actionsFor', { name: quotation.docNo })}
                    actions={[
                      quotation.status === 'draft'
                        ? {
                            key: 'edit',
                            label: t('quotations.actions.edit'),
                            render: <Link to={to(quotation, 'edit')} />,
                          }
                        : null,
                    ]}
                  />
                );
              },
            } satisfies ColumnDef<Quotation>,
          ]
        : []),
    ];
  }, [t, locale, location.search, update.can]);

  /**
   * RS-SAL-032：一行一张草稿报价单。文件先解析再试运行；有行级问题只报行号与原因、
   * 不确认导入；没有问题时确认，整批落在一个事务里。入口按 quotations.create 收窄。
   */
  const importQuotations = async (file: File): Promise<void> => {
    setImporting(true);
    try {
      const body = new FormData();
      body.append('file', file);
      const parsed = await api.request<{ token: string }>({
        path: 'imports/quotations/parse',
        method: 'POST',
        body,
      });
      const tried = await api.request<ImportReport>({
        path: 'imports/quotations/dry-run',
        method: 'POST',
        json: { token: parsed.token },
      });
      if (tried.errorCount > 0) {
        toaster.show({
          type: 'error',
          title: t('quotations.importFailed'),
          description: tried.issues
            .map((issue) =>
              t('quotations.importRowError', {
                row: issue.row,
                message: issue.message,
              }),
            )
            .join('; '),
        });
        return;
      }
      const done = await api.request<ImportReport>({
        path: 'imports/quotations/commit',
        method: 'POST',
        json: { token: parsed.token, mode: 'skip' },
      });
      toaster.show({
        type: 'success',
        title: t('quotations.importDone', { count: done.wouldCreate }),
      });
      list.reload();
    } catch (error) {
      toaster.show({ type: 'error', title: errorText(error, t) });
    } finally {
      setImporting(false);
    }
  };

  const skeleton = list.skeleton;
  const actions = create.can ? (
    <div className='flex flex-wrap items-center gap-2'>
      <ImportFileButton
        importLabel={t('quotations.actions.import')}
        templateLabel={t('quotations.actions.downloadTemplate')}
        templateHref={resolveAssetUrl('/import-samples/quotations.csv')}
        templateFilename='quotations.csv'
        disabled={importing}
        onFile={(file) => void importQuotations(file)}
      />
      <NewButton
        to={`/quotations/new${location.search}`}
        label={t('quotations.actions.new')}
      />
    </div>
  ) : undefined;
  return (
    <ListPage
      title={t('quotations.title')}
      description={t('quotations.description')}
      actions={actions}
    >
      <DataTable<Quotation>
        columns={skeleton ? skeletonColumns(columns, (row) => t('erp.list.loadingRow', { row }), false) : columns}
        data={skeleton ? skeletonRows<Quotation>(SKELETON_ROW_COUNT) : list.rows}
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
        onClearFilters={list.clearFilters}
        filtered={list.filtered}
        pagination={!skeleton}
        showSelectedCount={false}
        emptyMessage={t('quotations.empty')}
        search={
          <ListSearch
            value={list.q}
            onSearch={list.setSearch}
            label={t('quotations.searchLabel')}
          />
        }
        toolbar={() => (
          <>
            <FilterToggle
              expanded={showFilters}
              applied={applied}
              onClick={() => setExpanded(!showFilters)}
            />
            <ResultCount count={list.total} />
          </>
        )}
        filterPanel={
          showFilters ? (
            <FilterRow>
              <SelectFilter
                label={t('quotations.filters.status')}
                value={list.filters.status ?? ''}
                options={['draft', 'confirmed', 'converted', 'void'].map((status) => ({
                  value: status,
                  label: t(`quotations.status.${status}`),
                }))}
                onChange={(value) => list.setFilter('status', value)}
              />
              <SelectFilter
                label={t('quotations.filters.handler')}
                value={list.filters.handlerUserId ?? ''}
                options={(people.items ?? []).map((person) => ({
                  value: person.userId,
                  label: person.name ?? person.userId,
                }))}
                onChange={(value) => list.setFilter('handlerUserId', value)}
              />
              <SelectFilter
                label={t('quotations.filters.item')}
                value={list.filters.itemId ?? ''}
                options={(items.items ?? []).map((item) => ({
                  value: item.id,
                  label: item.code ? `${item.code} ${item.name ?? ''}` : item.name ?? item.id,
                }))}
                onChange={(value) => list.setFilter('itemId', value)}
              />
              {dictView.can ? (
                <SelectFilter
                  label={t('quotations.filters.settlement')}
                  value={list.filters.settlementCode ?? ''}
                  options={dictChoices(settlements.items)}
                  onChange={(value) => list.setFilter('settlementCode', value)}
                />
              ) : null}
              {customerView.can ? (
                <PartnerFilter
                  kind='customer'
                  label={t('quotations.filters.customer')}
                  value={list.filters.customerId ?? ''}
                  options={(customers.items ?? []).map((customer) => ({
                    value: customer.id,
                    label: `${customer.code} ${customer.name}`,
                  }))}
                  onChange={(value) => list.setFilter('customerId', value)}
                />
              ) : null}
              {dictView.can ? (
                <SelectFilter
                  label={t('quotations.filters.project')}
                  value={list.filters.projectCode ?? ''}
                  options={dictChoices(projects.items)}
                  onChange={(value) => list.setFilter('projectCode', value)}
                />
              ) : null}
              <DayFilter
                label={t('quotations.filters.validFrom')}
                value={list.filters.validFrom ?? ''}
                onChange={(day) => list.setFilter('validFrom', day)}
              />
              <DayFilter
                label={t('quotations.filters.validTo')}
                value={list.filters.validTo ?? ''}
                onChange={(day) => list.setFilter('validTo', day)}
              />
            </FilterRow>
          ) : undefined
        }
      />
      {/* 新建与详情的子页盖在列表上。 */}
      <Outlet />
    </ListPage>
  );
}
