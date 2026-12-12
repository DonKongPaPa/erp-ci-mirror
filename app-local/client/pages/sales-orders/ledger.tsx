import { ApiClientError, resolveListState } from '@nocobase/app-client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, type ReactElement, type ReactNode } from 'react';

import { DataTable } from '#components/data-table';
import type { Translate } from '#components/erp/messages';
import { StatusBadge } from '#components/status-badge';
import { useListData } from '#hooks/use-list-data';

import { Dash } from '../orders/fields.js';
import { formatAmount, formatDateTime } from '../orders/model.js';
import {
  salesLedgerPath,
  type SalesFinanceRow,
  type SalesLedgerRow,
  type SalesLedgerTab,
  type SalesOutboundRow,
  type SalesReturnRow,
} from './ledger-model.js';

/**
 * R-022 第 5 条：销售订单详情的六个台账页签。
 * 行、列与空态都按各端点既有形状；端点为销售侧列表加了只读 salesOrderId 筛选，
 * 所以这里只按页签取数，不在前端做二次过滤。
 */
function statusCell(status: string, prefix: string, t: Translate): ReactNode {
  return (
    <StatusBadge size='sm' tone='neutral'>
      {t(`${prefix}.${status}`, { defaultValue: status })}
    </StatusBadge>
  );
}

function amountCell(value: number | undefined, locale: string): ReactNode {
  return value === undefined ? (
    <Dash />
  ) : (
    <span className='tabular-nums'>{formatAmount(value, locale)}</span>
  );
}

export function SalesOrderLedgerPanel({
  tab,
  orderId,
}: {
  readonly tab: SalesLedgerTab;
  readonly orderId: string;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const path = salesLedgerPath(tab, orderId);
  // 换页签就是换端点、换列：不沿用上一页签的行。
  const list = useListData<{ items: readonly SalesLedgerRow[]; total: number }>(path, {
    keepPreviousData: false,
  });
  const status = list.error instanceof ApiClientError ? list.error.status : undefined;

  const columns = useMemo<ColumnDef<SalesLedgerRow>[]>(() => {
    const l = t;
    switch (tab) {
      case 'outbound':
        return [
          {
            id: 'docNo',
            header: l('salesOrders.ledger.docNo'),
            cell: ({ row }) => (
              <span className='font-medium tabular-nums'>
                {(row.original as SalesOutboundRow).docNo}
              </span>
            ),
          },
          {
            id: 'docDate',
            header: l('salesOrders.ledger.date'),
            cell: ({ row }) => (row.original as SalesOutboundRow).docDate ?? <Dash />,
          },
          {
            id: 'warehouse',
            header: l('salesOrders.ledger.warehouse'),
            cell: ({ row }) => {
              const warehouses = (row.original as SalesOutboundRow).warehouses;
              return warehouses === undefined || warehouses.length === 0 ? (
                <Dash />
              ) : (
                <span className='wrap-anywhere'>
                  {warehouses.map((one) => one.name).join('、')}
                </span>
              );
            },
          },
          {
            id: 'status',
            header: l('salesOrders.ledger.status'),
            cell: ({ row }) =>
              statusCell((row.original as SalesOutboundRow).status, 'stockDocs.status', l),
          },
        ];
      case 'return':
        return [
          {
            id: 'docNo',
            header: l('salesOrders.ledger.docNo'),
            cell: ({ row }) => (
              <span className='font-medium tabular-nums'>
                {(row.original as SalesReturnRow).docNo}
              </span>
            ),
          },
          {
            id: 'partner',
            header: l('salesOrders.ledger.partner'),
            cell: ({ row }) => (row.original as SalesReturnRow).partner?.name ?? <Dash />,
          },
          {
            id: 'createdAt',
            header: l('salesOrders.ledger.date'),
            cell: ({ row }) => formatDateTime((row.original as SalesReturnRow).createdAt, locale),
          },
          {
            id: 'status',
            header: l('salesOrders.ledger.status'),
            cell: ({ row }) =>
              statusCell((row.original as SalesReturnRow).status, 'returns.status', l),
          },
        ];
      default:
        return [
          {
            id: 'docNo',
            header: l('salesOrders.ledger.docNo'),
            cell: ({ row }) => (
              <span className='font-medium tabular-nums'>
                {(row.original as SalesFinanceRow).docNo}
              </span>
            ),
          },
          {
            id: 'date',
            header: l('salesOrders.ledger.date'),
            cell: ({ row }) => (row.original as SalesFinanceRow).date ?? <Dash />,
          },
          {
            id: 'customer',
            header: l('salesOrders.ledger.partner'),
            cell: ({ row }) => (row.original as SalesFinanceRow).customer?.name ?? <Dash />,
          },
          {
            id: 'totalAmount',
            header: l('salesOrders.ledger.amount'),
            cell: ({ row }) => amountCell((row.original as SalesFinanceRow).totalAmount, locale),
          },
          {
            id: 'status',
            header: l('salesOrders.ledger.status'),
            cell: ({ row }) =>
              statusCell((row.original as SalesFinanceRow).status, 'finance.status', l),
          },
        ];
    }
  }, [tab, t, locale]);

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
    <div data-testid={`sales-ledger-panel-${tab}`}>
      <DataTable<SalesLedgerRow>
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
        emptyMessage={t('salesOrders.ledger.empty')}
      />
    </div>
  );
}
