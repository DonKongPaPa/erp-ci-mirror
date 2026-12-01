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
import { ledgerPath, type PurchaseLedgerTab } from './ledger-model.js';

/**
 * R-021 条目 11（差距表第 1 条）：采购订单详情的五个台账页签。
 * 数据一律来自既有列表端点加可选筛选参数（入库按来源单、其余按行上的订单 id）；
 * 页签显隐由 order-detail 按会话**已有**的读动作决定，本组件不判权限、不发没有页签的请求。
 */

interface Ref {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}
interface ReceiptRow {
  readonly id: string;
  readonly docNo: string;
  readonly docDate?: string | null;
  readonly status: string;
  readonly warehouses?: readonly { readonly id: string; readonly name: string }[];
}
interface FinanceRow {
  readonly id: string;
  readonly docNo: string;
  readonly date: string;
  readonly status: string;
  readonly supplier?: Ref | null;
  readonly totalAmount?: number;
}
interface InspectionRow {
  readonly id: string;
  readonly docNo: string;
  readonly inspectionDate: string;
  readonly status: string;
  readonly verdict?: 'pass' | 'fail' | null;
  readonly supplier?: Ref | null;
}
interface ReturnRow {
  readonly id: string;
  readonly docNo: string;
  readonly status: string;
  readonly partner?: Ref | null;
  readonly createdAt: string;
}

type LedgerRow = ReceiptRow | FinanceRow | InspectionRow | ReturnRow;

function statusCell(
  status: string,
  prefix: string,
  t: Translate,
): ReactNode {
  return (
    <StatusBadge size='sm' tone='neutral'>
      {t(`${prefix}.${status}`, { defaultValue: status })}
    </StatusBadge>
  );
}

function amountCell(
  value: number | undefined,
  locale: string,
): ReactNode {
  return value === undefined ? (
    <Dash />
  ) : (
    <span className='tabular-nums'>{formatAmount(value, locale)}</span>
  );
}

/**
 * 一个页签的台账表。行键、列与空态都按各端点的既有形状；
 * 403 / 404 只给一句说明（先授权后读内容，页签显隐在 order-detail，这里兜底）。
 */
export function PurchaseOrderLedgerPanel({
  tab,
  orderId,
}: {
  readonly tab: PurchaseLedgerTab;
  readonly orderId: string;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const path = ledgerPath(tab, orderId);
  // 每个页签是不同端点、不同形状：不沿用上一页签的数据，换页签时先空表再取。
  const list = useListData<{ items: readonly LedgerRow[]; total: number }>(path, {
    keepPreviousData: false,
  });
  const status = list.error instanceof ApiClientError ? list.error.status : undefined;

  const columns = useMemo<ColumnDef<LedgerRow>[]>(() => {
    const ref = (value: Ref | null | undefined): ReactNode =>
      value?.name ?? <Dash />;
    const l = t;
    switch (tab) {
      case 'receipt':
        return [
          {
            id: 'docNo',
            header: l('purchaseOrders.ledger.docNo'),
            cell: ({ row }) => (
              <span className='font-medium tabular-nums'>
                {(row.original as ReceiptRow).docNo}
              </span>
            ),
          },
          {
            id: 'docDate',
            header: l('purchaseOrders.ledger.docDate'),
            cell: ({ row }) => (row.original as ReceiptRow).docDate ?? <Dash />,
          },
          {
            id: 'warehouse',
            header: l('purchaseOrders.ledger.warehouse'),
            cell: ({ row }) => {
              const warehouses = (row.original as ReceiptRow).warehouses;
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
            header: l('purchaseOrders.ledger.status'),
            cell: ({ row }) =>
              statusCell((row.original as ReceiptRow).status, 'stockDocs.status', l),
          },
        ];
      case 'invoice':
      case 'payment':
        return [
          {
            id: 'docNo',
            header: l('purchaseOrders.ledger.docNo'),
            cell: ({ row }) => (
              <span className='font-medium tabular-nums'>
                {(row.original as FinanceRow).docNo}
              </span>
            ),
          },
          {
            id: 'date',
            header: l('purchaseOrders.ledger.date'),
            cell: ({ row }) => (row.original as FinanceRow).date,
          },
          {
            id: 'supplier',
            header: l('purchaseOrders.ledger.partner'),
            cell: ({ row }) => ref((row.original as FinanceRow).supplier),
          },
          {
            id: 'totalAmount',
            header: l('purchaseOrders.ledger.amount'),
            cell: ({ row }) =>
              amountCell((row.original as FinanceRow).totalAmount, locale),
          },
          {
            id: 'status',
            header: l('purchaseOrders.ledger.status'),
            cell: ({ row }) =>
              statusCell((row.original as FinanceRow).status, 'finance.status', l),
          },
        ];
      case 'inspection':
        return [
          {
            id: 'docNo',
            header: l('purchaseOrders.ledger.docNo'),
            cell: ({ row }) => (
              <span className='font-medium tabular-nums'>
                {(row.original as InspectionRow).docNo}
              </span>
            ),
          },
          {
            id: 'inspectionDate',
            header: l('purchaseOrders.ledger.docDate'),
            cell: ({ row }) => (row.original as InspectionRow).inspectionDate,
          },
          {
            id: 'supplier',
            header: l('purchaseOrders.ledger.partner'),
            cell: ({ row }) => ref((row.original as InspectionRow).supplier),
          },
          {
            id: 'verdict',
            header: l('purchaseOrders.ledger.verdict'),
            cell: ({ row }) => {
              const verdict = (row.original as InspectionRow).verdict;
              return verdict === undefined || verdict === null ? (
                <Dash />
              ) : (
                l(`inspections.verdict.${verdict}`)
              );
            },
          },
          {
            id: 'status',
            header: l('purchaseOrders.ledger.status'),
            cell: ({ row }) =>
              statusCell((row.original as InspectionRow).status, 'inspections.status', l),
          },
        ];
      case 'return':
        return [
          {
            id: 'docNo',
            header: l('purchaseOrders.ledger.docNo'),
            cell: ({ row }) => (
              <span className='font-medium tabular-nums'>
                {(row.original as ReturnRow).docNo}
              </span>
            ),
          },
          {
            id: 'partner',
            header: l('purchaseOrders.ledger.partner'),
            cell: ({ row }) => ref((row.original as ReturnRow).partner),
          },
          {
            id: 'createdAt',
            header: l('purchaseOrders.ledger.date'),
            cell: ({ row }) =>
              formatDateTime((row.original as ReturnRow).createdAt, locale),
          },
          {
            id: 'status',
            header: l('purchaseOrders.ledger.status'),
            cell: ({ row }) =>
              statusCell((row.original as ReturnRow).status, 'returns.status', l),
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
    <div data-testid={`purchase-ledger-panel-${tab}`}>
      <DataTable<LedgerRow>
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
        emptyMessage={t('purchaseOrders.ledger.empty')}
      />
    </div>
  );
}
