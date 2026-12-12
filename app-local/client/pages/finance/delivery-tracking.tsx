import { useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useEffect, useMemo, useState, type ReactElement } from 'react';

import { DataTable } from '#components/data-table';
import { ListPage } from '#components/erp/list-page';
import { formatAmount } from '../orders/model.js';

/** RS-FIN-019：财务侧采购物品入库追踪表。只读，数据全部来自 /finance/delivery-tracking。 */
interface TrackingRow {
  readonly order: { readonly id: string; readonly no: string; readonly date: string };
  readonly partner: { readonly id: string; readonly code: string; readonly name: string } | null;
  readonly item: {
    readonly id: string; readonly code: string; readonly name: string;
    readonly spec: string | null; readonly unitCode: string;
    readonly barcode: string | null; readonly categoryCode: string | null;
  };
  readonly taxIncludedPrice: number | null;
  readonly qty: number;
  readonly taxIncludedAmount: number | null;
  readonly doneQty: number;
  readonly returnQty: number;
  readonly actualQty: number;
  readonly pendingQty: number;
  readonly projectCode: string | null;
  readonly deliveryDate: string | null;
  readonly deliveryStatus: 'shipped' | 'partial' | 'none';
  readonly overdue: boolean;
  readonly overdueDays: number | null;
}

export function FinanceDeliveryTrackingPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const view = useCan({ resource: { type: 'composite', id: 'purchaseOrders' }, action: 'financeView' });
  const [rows, setRows] = useState<readonly TrackingRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!view.can) return;
    const controller = new AbortController();
    void api.request<TrackingRow[]>({
      path: 'finance/delivery-tracking', signal: controller.signal,
    })
      .then((data) => {
        if (!controller.signal.aborted) { setRows(data); setError(false); }
      })
      .catch(() => {
        if (!controller.signal.aborted) { setRows([]); setError(true); }
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api, view.can]);

  const columns = useMemo<ColumnDef<TrackingRow>[]>(() => [
    { id: 'orderNo', header: t('deliveryTracking.orderNo'), cell: ({ row }) => row.original.order.no },
    { id: 'orderDate', header: t('deliveryTracking.orderDate'), cell: ({ row }) => row.original.order.date },
    {
      id: 'supplier', header: t('deliveryTracking.supplier'),
      cell: ({ row }) => row.original.partner?.name ?? '—',
    },
    {
      id: 'item', header: t('deliveryTracking.item'),
      cell: ({ row }) => `${row.original.item.code} ${row.original.item.name}`,
    },
    { id: 'qty', header: t('deliveryTracking.qty'), cell: ({ row }) => row.original.qty },
    { id: 'doneQty', header: t('deliveryTracking.doneQty'), cell: ({ row }) => row.original.doneQty },
    { id: 'returnQty', header: t('deliveryTracking.returnQty'), cell: ({ row }) => row.original.returnQty },
    { id: 'actualQty', header: t('deliveryTracking.actualQty'), cell: ({ row }) => row.original.actualQty },
    { id: 'pendingQty', header: t('deliveryTracking.pendingQty'), cell: ({ row }) => row.original.pendingQty },
    {
      id: 'deliveryDate', header: t('deliveryTracking.deliveryDate'),
      cell: ({ row }) => row.original.deliveryDate ?? '—',
    },
    {
      id: 'deliveryStatus', header: t('deliveryTracking.deliveryStatus'),
      cell: ({ row }) => t(`deliveryTracking.status.${row.original.deliveryStatus}`),
    },
    {
      id: 'overdue', header: t('deliveryTracking.overdueDays'),
      cell: ({ row }) => row.original.overdue && row.original.overdueDays !== null
        ? t('deliveryTracking.overdueDaysValue', { days: row.original.overdueDays })
        : '—',
    },
    {
      id: 'taxIncludedAmount',
      header: () => <span className='block text-right'>{t('deliveryTracking.taxIncludedAmount')}</span>,
      cell: ({ row }) => (
        <span className='tabular-nums text-right'>
          {row.original.taxIncludedAmount === null
            ? '' : formatAmount(row.original.taxIncludedAmount, locale)}
        </span>
      ),
    },
  ], [t, locale]);

  return (
    <ListPage
      title={t('deliveryTracking.title')}
      description={t('deliveryTracking.description')}
    >
      {!view.can ? <p role='alert'>{t('erp.errors.denied')}</p> : null}
      {error ? <p role='alert'>{t('erp.errors.network')}</p> : null}
      {loading && view.can ? <p role='status'>{t('status.loading')}</p> : null}
      <DataTable<TrackingRow>
        columns={columns}
        data={rows}
        getRowId={(row, index) => row.order.id + row.item.id + index}
        emptyMessage={t('deliveryTracking.empty')}
      />
    </ListPage>
  );
}

export default FinanceDeliveryTrackingPage;
