import { resolveListState } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, type ReactElement } from 'react';
import { Outlet, useLocation, useSearchParams } from 'react-router';

import {
  DOCUMENT_CORRECTION_RESOURCE,
  type Correction,
  type CorrectionPage,
  type CorrectionTab,
  correctionApplicant,
  correctionStatusTone,
  formatCorrectionTime,
} from '#components/erp/correction-shared';
import { CorrectionWithdrawButton } from '#components/erp/correction-withdraw';
import {
  ListPage,
  ListTabs,
  ResultCount,
} from '#components/erp/list-page';
import { DataTable } from '#components/data-table';
import { RecordLink } from '#components/record-link';
import { StatusBadge } from '#components/status-badge';
import { useListData } from '#hooks/use-list-data';

import { CORRECTION_SCOPES, statusLabel } from './model.js';

const PAGE_SIZE = 20;

/** 申请列表：页签与页码记在地址栏，两个页签各自发自己的请求。 */
export default function DocumentCorrectionsPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const view = useCan({ resource: DOCUMENT_CORRECTION_RESOURCE, action: 'view' });
  const review = useCan({ resource: DOCUMENT_CORRECTION_RESOURCE, action: 'review' });
  const rawTab = params.get('tab') ?? '';
  const tab: CorrectionTab = CORRECTION_SCOPES.includes(rawTab as CorrectionTab)
    ? (rawTab as CorrectionTab)
    : 'pending';
  const page = Math.max(1, Number(params.get('page') ?? '1') || 1);
  const enabled = tab === 'pending' ? review.can : view.can;
  const query = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
  if (tab === 'pending') query.set('status', 'requested');
  const path = `document-corrections?${query.toString()}`;
  const list = useListData<CorrectionPage>(path, {
    keepPreviousData: true,
    active: enabled,
  });
  const items = list.data?.items ?? [];
  const listState = resolveListState(
    {
      data: list.data,
      error: list.error,
      isPending: list.loading && list.data === undefined,
    },
    items.length,
    false,
  );

  const setTab = (next: string): void => {
    const updated = new URLSearchParams(params);
    updated.delete('page');
    if (next === 'submitted') updated.set('tab', next);
    else updated.delete('tab');
    setParams(updated, { replace: true });
  };
  const setPage = (
    updater:
      | { pageIndex: number; pageSize: number }
      | ((old: { pageIndex: number; pageSize: number }) => {
          pageIndex: number;
          pageSize: number;
        }),
  ): void => {
    const current = { pageIndex: page - 1, pageSize: PAGE_SIZE };
    const next = typeof updater === 'function' ? updater(current) : updater;
    const updated = new URLSearchParams(params);
    updated.set('page', String(next.pageIndex + 1));
    setParams(updated, { replace: true });
  };

  const columns = useMemo<ColumnDef<Correction>[]>(
    () => [
      {
        id: 'doc',
        header: t('documentCorrections.fields.doc'),
        cell: ({ row }) => {
          const item = row.original;
          const search = location.search;
          return (
            <span className='flex min-w-0 flex-col'>
              <span className='text-muted-foreground wrap-anywhere'>
                {item.docType}
              </span>
              <RecordLink
                data-testid='correction-link'
                to={{ pathname: `/document-corrections/${encodeURIComponent(item.id)}`, search }}
              >
                {item.docNo ?? item.docId}
              </RecordLink>
            </span>
          );
        },
      },
      {
        id: 'applicant',
        header: t('documentCorrections.fields.applicant'),
        cell: ({ row }) => (
          <span data-testid='correction-applicant' className='flex min-w-0 flex-col'>
            <span className='font-medium wrap-anywhere'>
              {correctionApplicant(row.original).name}
            </span>
            <span className='text-muted-foreground wrap-anywhere'>
              {correctionApplicant(row.original).userId}
            </span>
          </span>
        ),
      },
      {
        id: 'reason',
        header: t('documentCorrections.fields.reason'),
        cell: ({ row }) => (
          <span className='wrap-anywhere' title={row.original.reason}>
            {row.original.reason}
          </span>
        ),
      },
      {
        id: 'status',
        header: t('documentCorrections.fields.status'),
        cell: ({ row }) => (
          <StatusBadge tone={correctionStatusTone(row.original.status)} size='sm'>
            {statusLabel(t, row.original.status)}
          </StatusBadge>
        ),
      },
      {
        id: 'createdAt',
        header: t('documentCorrections.fields.createdAt'),
        cell: ({ row }) => formatCorrectionTime(row.original.createdAt, locale),
      },
      {
        id: 'actions',
        header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
        cell: ({ row }) => (
          <CorrectionWithdrawButton
            correction={row.original}
            onWithdrawn={list.reload}
          />
        ),
      },
    ],
    [t, locale, location.search, list.reload],
  );

  return (
    <ListPage
      title={t('documentCorrections.title')}
      description={t('documentCorrections.description')}
      tabs={
        <ListTabs
          items={CORRECTION_SCOPES.map((scope) => ({
            key: scope,
            label: t(`documentCorrections.scope.${scope}`),
          }))}
          value={tab}
          onChange={setTab}
        />
      }
    >
      <DataTable<Correction>
        rowLink={(row) => `/document-corrections/${encodeURIComponent(row.original.id)}${location.search}`}
        columns={columns}
        data={items}
        getRowId={(row) => row.id}
        manualPagination
        rowCount={list.data?.total ?? 0}
        paginationState={{ pageIndex: page - 1, pageSize: PAGE_SIZE }}
        onPaginationChange={setPage}
        pageSizeOptions={[PAGE_SIZE]}
        showSelectedCount={false}
        loading={list.loading}
        loadingIdentity={path}
        listState={enabled ? listState : 'forbidden'}
        onRetry={list.reload}
        emptyMessage={t(
          tab === 'pending'
            ? 'documentCorrections.pending.empty'
            : 'documentCorrections.submitted.empty',
        )}
        summary={<ResultCount count={list.data?.total ?? 0} />}
      />
      {/* 更正申请详情从这里出来。 */}
      <Outlet />
    </ListPage>
  );
}
