import { useApiClient } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useEffect, useMemo, useState, type ReactElement } from 'react';

import { DataTable } from '#components/data-table';
import { DateField } from '#components/erp/date-field';
import { FeedbackForm } from '#components/feedback-form';
import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import { Input } from '#components/ui/input';

import {
  OrdersClient,
  type PurchaseOption,
} from './client.js';
import { PURCHASE } from './kinds.js';

/**
 * R-021 条目 8：采购订单新建页「从销售订单选择」。
 * 读销售订单上的窄读动作：只有单号、日期、物品与数量；没有客户、价格、金额与联系方式。
 * 选中后把该订单的明细行带进采购草稿，单价留空由采购补。
 */
export function PurchaseFromSalesDialog({
  open,
  onOpenChange,
  onPick,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPick: (option: PurchaseOption) => void;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const client = useMemo(() => new OrdersClient(api, PURCHASE), [api]);
  const [filters, setFilters] = useState({ orderNo: '', from: '', to: '' });
  const [query, setQuery] = useState(filters);
  const [rows, setRows] = useState<readonly PurchaseOption[]>([]);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    client
      .purchaseOptions({ ...query, pageSize: 100 })
      .then((page) => {
        if (!controller.signal.aborted) {
          setError(undefined);
          setRows(page.items);
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setRows([]);
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      });
    return () => controller.abort();
  }, [open, client, query]);

  const columns = useMemo<ColumnDef<PurchaseOption>[]>(
    () => [
      {
        id: 'orderNo',
        header: t('orderDocs.fields.orderNo'),
        cell: ({ row }) => (
          <span className='font-medium tabular-nums'>{row.original.orderNo}</span>
        ),
      },
      {
        id: 'orderDate',
        header: t('orderDocs.fields.orderDate'),
        cell: ({ row }) => row.original.orderDate,
      },
      {
        id: 'itemSummary',
        header: t('orderDocs.fields.itemSummary'),
        cell: ({ row }) => {
          const items = row.original.itemSummary ?? [];
          if (items.length === 0) return '—';
          const names = items.slice(0, 3).map((one) => `${one.code} ${one.name}`);
          return (
            <span title={items.map((one) => `${one.code} ${one.name}`).join('\n')}>
              {names.join('、')}
              {items.length > 3 ? ` +${items.length - 3}` : ''}
            </span>
          );
        },
      },
      {
        id: 'qty',
        header: t('orderDocs.fields.qty'),
        cell: ({ row }) => (
          <span className='tabular-nums'>
            {row.original.lines.reduce((sum, line) => sum + line.qty, 0)}
          </span>
        ),
      },
      {
        id: 'pick',
        header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
        cell: ({ row }) => (
          <Button
            size='sm'
            variant='outline'
            aria-label={t('orderDocs.pickSalesOrder', { orderNo: row.original.orderNo })}
            onClick={() => {
              onPick(row.original);
              onOpenChange(false);
            }}
          >
            {t('stockDocs.pick')}
          </Button>
        ),
      },
    ],
    [t, onPick, onOpenChange],
  );

  const filterInput = (
    name: 'orderNo',
    label: string,
  ): ReactElement => (
    <label className='flex flex-col gap-1 text-sm'>
      <span className='font-medium'>{label}</span>
      <Input
        aria-label={label}
        value={filters[name]}
        onChange={(event) =>
          setFilters((old) => ({ ...old, [name]: event.target.value }))
        }
      />
    </label>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='max-w-4xl'>
        <DialogHeader>
          <DialogTitle>{t('orderDocs.pickSalesOrderTitle')}</DialogTitle>
          <DialogDescription>{t('orderDocs.pickSalesOrderHint')}</DialogDescription>
        </DialogHeader>
        <FeedbackForm
          onSubmit={(event) => {
            event.preventDefault();
            setQuery({
              orderNo: filters.orderNo.trim(),
              from: filters.from,
              to: filters.to,
            });
          }}
          className='grid gap-3 sm:grid-cols-3'
        >
          {filterInput('orderNo', t('orderDocs.fields.orderNo'))}
          <label className='flex flex-col gap-1 text-sm'>
            <span className='font-medium'>{t('orderDocs.filters.createdFrom')}</span>
            <DateField
              ariaLabel={t('orderDocs.filters.createdFrom')}
              value={filters.from}
              onChange={(next) => setFilters((old) => ({ ...old, from: next }))}
            />
          </label>
          <label className='flex flex-col gap-1 text-sm'>
            <span className='font-medium'>{t('orderDocs.filters.createdTo')}</span>
            <DateField
              ariaLabel={t('orderDocs.filters.createdTo')}
              value={filters.to}
              onChange={(next) => setFilters((old) => ({ ...old, to: next }))}
            />
          </label>
          <div className='flex items-end'>
            <Button type='submit' variant='outline'>
              {t('erp.list.filters')}
            </Button>
          </div>
        </FeedbackForm>
        {error ? <p role='alert' className='text-sm text-destructive'>{error}</p> : null}
        <DataTable<PurchaseOption>
          columns={columns}
          data={rows}
          getRowId={(row) => row.id}
          pagination={false}
          showSelectedCount={false}
          sortableColumns={[]}
          emptyMessage={t('orderDocs.noSalesOrdersToPick')}
        />
      </DialogContent>
    </Dialog>
  );
}
