import { ApiClientError, resolveListState } from '@nocobase/app-client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, type ReactElement } from 'react';

import { DataTable } from '#components/data-table';
import { RecordLink } from '#components/record-link';
import { useListData } from '#hooks/use-list-data';

import type { RequestStatus } from '../purchase-requests/client.js';
import { RequestStatusBadge } from '../purchase-requests/fields.js';
import { Dash } from './fields.js';
import { formatNumber } from './model.js';

interface LinkedRequestRow {
  readonly id: string;
  readonly docNo: string;
  readonly requestDate: string;
  readonly status: RequestStatus;
  readonly totalQty: number | null;
}

/**
 * R-130 第一片：销售订单详情的「请购单」子页签。
 * 照 R-022 既有子页签的做法，用请购单列表端点的只读 salesOrderId 筛选取数，不在前端过滤。
 */
export function OrderPurchaseRequestsPanel({
  salesOrderId,
}: {
  readonly salesOrderId: string;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const query = new URLSearchParams({ salesOrderId, pageSize: '20' });
  const path = `purchase-requests?${query.toString()}`;
  const list = useListData<{ items: readonly LinkedRequestRow[]; total: number }>(path, {
    keepPreviousData: false,
  });
  const status = list.error instanceof ApiClientError ? list.error.status : undefined;

  const columns = useMemo<ColumnDef<LinkedRequestRow>[]>(() => [
    {
      id: 'docNo',
      header: t('purchaseRequests.fields.docNo'),
      cell: ({ row }) => (
        <RecordLink to={`/purchase-requests/${encodeURIComponent(row.original.id)}`}>
          {row.original.docNo}
        </RecordLink>
      ),
    },
    {
      id: 'status',
      header: t('salesOrders.ledger.status'),
      cell: ({ row }) => <RequestStatusBadge status={row.original.status} />,
    },
    {
      id: 'qty',
      header: t('purchaseRequests.fields.qty'),
      meta: { mobile: 'field' },
      cell: ({ row }) => row.original.totalQty === null ? (
        <Dash />
      ) : (
        <span className='tabular-nums'>{formatNumber(row.original.totalQty, locale)}</span>
      ),
    },
  ], [t, locale]);

  const items = list.data?.items ?? [];
  const listState = resolveListState(
    { data: list.data, error: list.error, isPending: list.loading && list.data === undefined },
    items.length,
    false,
  );

  if (status === 403 || status === 404) {
    return (
      <p role='alert' className='text-sm text-muted-foreground'>
        {t('erp.errors.denied')}
      </p>
    );
  }

  return (
    <div data-testid='sales-purchase-requests-panel'>
      <DataTable<LinkedRequestRow>
        columns={columns}
        data={items}
        getRowId={(row) => row.id}
        pagination={false}
        showSelectedCount={false}
        sortableColumns={[]}
        loading={list.loading}
        loadingIdentity={path}
        listState={listState}
        onRetry={list.reload}
        emptyMessage={t('salesOrders.purchaseRequests.empty')}
      />
    </div>
  );
}
