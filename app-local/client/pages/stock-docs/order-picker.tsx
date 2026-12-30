import { useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useEffect, useMemo, useState, type ReactElement } from 'react';

import { DataTable } from '#components/data-table';
import { FeedbackForm } from '#components/feedback-form';
import { archiveSelectLabels } from '#components/erp/select-labels';
import { PartnerSearchSelect } from '#components/erp/partner-search-select';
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';

import {
  OrdersClient,
  type NarrowOrder,
} from '../orders/client.js';
import { PURCHASE, SALES } from '../orders/kinds.js';
import type { StockKind } from './kind.js';

interface PickerFilters {
  readonly q: string;
  readonly orderNo: string;
  readonly partnerId: string;
  readonly itemCode: string;
  readonly itemName: string;
  readonly spec: string;
  readonly status: string;
}

const EMPTY_FILTERS: PickerFilters = {
  q: '', orderNo: '', partnerId: '', itemCode: '', itemName: '', spec: '', status: '',
};

/**
 * 仓管在入库单、出库单上「从采购订单选择」「从销售订单选择」（R-020 加片）。
 * 读的是窄形状端点：订单里没有价格、金额、备注、经办人，只有收货/发货要素。
 * R-071 条目 5：单号、往来单位、物品编码 / 名称 / 规格、状态都可筛；
 * 每行带往来单位摘要与仍有剩余行的物品概要。
 * 选一张后把仍有剩余的行带进当前草稿，并记下来源单据，保存时由服务端校验行与数量。
 */
export function OrderPickerDialog({
  def,
  open,
  onOpenChange,
  onPick,
}: {
  readonly def: StockKind;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPick: (order: NarrowOrder) => void;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const client = useMemo(
    () => new OrdersClient(api, def.kind === 'in' ? PURCHASE : SALES),
    [api, def.kind],
  );
  const resource = def.kind === 'in' ? PURCHASE.resource : SALES.resource;
  const narrowAction = def.kind === 'in' ? 'receive' : 'ship';
  const may = useCan({ resource, action: narrowAction });
  const [filters, setFilters] = useState<PickerFilters>(EMPTY_FILTERS);
  const [query, setQuery] = useState<PickerFilters>(EMPTY_FILTERS);
  const [rows, setRows] = useState<readonly NarrowOrder[]>([]);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open || !may.can) return;
    const controller = new AbortController();
    client
      .receivable({
        q: query.q,
        orderNo: query.orderNo,
        partnerId: query.partnerId,
        itemCode: query.itemCode,
        itemName: query.itemName,
        spec: query.spec,
        status: query.status,
        pageSize: 100,
      })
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
  }, [open, may.can, client, query]);

  const partnerLabel = t(
    def.kind === 'in' ? 'purchaseOrders.partnerLabel' : 'salesOrders.partnerLabel',
  );
  const statuses = useMemo(
    () =>
      (def.kind === 'in'
        ? [
            { api: 'ordered', label: 'ordered' },
            { api: 'partially_received', label: 'partial' },
          ]
        : [
            { api: 'ordered', label: 'ordered' },
            { api: 'partially_shipped', label: 'partial' },
          ]),
    [def.kind],
  );

  const columns = useMemo<ColumnDef<NarrowOrder>[]>(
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
        id: 'partner',
        header: partnerLabel,
        cell: ({ row }) =>
          (row.original.supplier ?? row.original.customer)?.name ?? '—',
      },
      {
        id: 'itemSummary',
        header: t('stockDocs.columns.itemSummary'),
        cell: ({ row }) => {
          const items = row.original.itemSummary ?? [];
          if (items.length === 0) return '—';
          const names = items.slice(0, 3).map((one) => `${one.code} ${one.name}`);
          return (
            <span
              className='break-words'
              title={items.map((one) => `${one.code} ${one.name}`).join('\n')}
            >
              {names.join('、')}
              {items.length > 3 ? ` +${items.length - 3}` : ''}
            </span>
          );
        },
      },
      {
        id: 'remaining',
        header: t(`${def.kind === 'in' ? 'purchaseOrders' : 'salesOrders'}.actions.remaining`),
        cell: ({ row }) =>
          row.original.lines.reduce(
            (sum, line) => sum + Math.max(0, line.remainingQty),
            0,
          ),
      },
      {
        id: 'pick',
        header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
        cell: ({ row }) => (
          <Button
            size='sm'
            variant='outline'
            aria-label={t('stockDocs.pickOrder', { orderNo: row.original.orderNo })}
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
    [t, def.kind, partnerLabel, onPick, onOpenChange],
  );

  const filterInput = (
    name: keyof PickerFilters,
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

  const title = t(
    def.kind === 'in' ? 'stockDocs.pickPurchaseOrder' : 'stockDocs.pickSalesOrder',
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='max-w-5xl'>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t('stockDocs.pickOrderHint')}</DialogDescription>
        </DialogHeader>
        <FeedbackForm
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setQuery({
              ...filters,
              q: filters.q.trim(),
              orderNo: filters.orderNo.trim(),
              itemCode: filters.itemCode.trim(),
              itemName: filters.itemName.trim(),
              spec: filters.spec.trim(),
            });
          }}
          className='grid gap-3 sm:grid-cols-2 lg:grid-cols-3'
        >
          <label className='flex flex-col gap-1 text-sm'>
            <span className='font-medium'>{t('stockDocs.pickOrderSearch')}</span>
            <Input
              aria-label={t('stockDocs.pickOrderSearch')}
              placeholder={t('stockDocs.pickOrderSearch')}
              value={filters.q}
              onChange={(event) =>
                setFilters((old) => ({ ...old, q: event.target.value }))
              }
            />
          </label>
          {filterInput('orderNo', t('stockDocs.pickOrderNo'))}
          <label className='flex flex-col gap-1 text-sm'>
            <span className='font-medium'>{partnerLabel}</span>
            <PartnerSearchSelect
              kind={def.kind === 'in' ? 'supplier' : 'customer'}
              value={filters.partnerId}
              onChange={(value) =>
                setFilters((old) => ({ ...old, partnerId: value }))
              }
              labels={archiveSelectLabels(t, partnerLabel)}
            />
          </label>
          {filterInput('itemCode', t('stockDocs.pickItemCode'))}
          {filterInput('itemName', t('stockDocs.pickItemName'))}
          {filterInput('spec', t('stockDocs.pickSpec'))}
          <label className='flex flex-col gap-1 text-sm'>
            <span className='font-medium'>{t('stockDocs.pickStatus')}</span>
            <Select
              items={[
                { value: '__all__', label: t('erp.list.all') },
                ...statuses.map((status) => ({
                  value: status.api,
                  label: t(
                    `${def.kind === 'in' ? 'purchaseOrders' : 'salesOrders'}.status.${status.label}`,
                  ),
                })),
              ]}
              value={filters.status || '__all__'}
              onValueChange={(next) =>
                setFilters((old) => ({
                  ...old,
                  status: String(next) === '__all__' ? '' : String(next),
                }))
              }
            >
              <SelectTrigger aria-label={t('stockDocs.pickStatus')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[
                  { value: '__all__', label: t('erp.list.all') },
                  ...statuses.map((status) => ({
                    value: status.api,
                    label: t(
                      `${def.kind === 'in' ? 'purchaseOrders' : 'salesOrders'}.status.${status.label}`,
                    ),
                  })),
                ].map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <div className='flex items-end'>
            <Button type='submit' variant='outline'>
              {t('erp.list.filters')}
            </Button>
          </div>
        </FeedbackForm>
        {error ? <p role='alert' className='text-sm text-destructive'>{error}</p> : null}
        {!may.can ? (
          <p role='status' className='text-sm text-muted-foreground'>
            {t('erp.errors.denied')}
          </p>
        ) : (
          <DataTable<NarrowOrder>
            columns={columns}
            data={rows}
            getRowId={(row) => row.id}
            pagination={false}
            showSelectedCount={false}
            sortableColumns={[]}
            emptyMessage={t('stockDocs.noOrdersToPick')}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
