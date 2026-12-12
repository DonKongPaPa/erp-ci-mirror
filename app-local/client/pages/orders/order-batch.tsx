import { useApiClient, useToaster } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useState, type ReactElement } from 'react';

import { AmountField } from '#components/erp/amount-field';
import { errorText } from '#components/erp/messages';
import { DatePicker } from '#components/date-picker';
import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';

import type { Order, OrdersClient } from './client.js';
import { useReferencePage, type WarehouseOption } from './reference.js';

/**
 * RS-SAL-017：销售订单列表勾选多行后的批量下游动作。
 * 旧系统原文只列了动作名，合并规则明写「没查到」；这里按验收口径落：
 * 出库沿用按订单生成一张草稿的既有端点（逐单循环，不新增端点）；
 * 合并开票 / 合并收款沿用财务建单端点的多行能力，一次请求生成一张单据。
 */
type BatchKind = 'issue' | 'invoice' | 'receipt';

export interface OrderBatchActionsProps {
  readonly orders: readonly Order[];
  readonly client: OrdersClient;
  readonly canIssue: boolean;
  readonly canInvoice: boolean;
  readonly canReceipt: boolean;
  readonly canWarehouse: boolean;
  readonly onDone: () => void;
  /** 局部失败时只撤掉已成功的勾选，让失败的那几张还能重试；全成功时由 onDone 统一清空。 */
  readonly onSettled?: (succeededIds: readonly string[]) => void;
}

const today = (): string => new Date().toISOString().slice(0, 10);

const money = (value: number | null | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

function openAmount(order: Order, kind: BatchKind): string {
  const already = kind === 'invoice'
    ? money(order.invoicedAmount)
    : money(order.receivedAmount);
  return Math.max(0, Math.round((money(order.payableTotal) - already) * 100) / 100).toFixed(2);
}

export function OrderBatchActions({
  orders,
  client,
  canIssue,
  canInvoice,
  canReceipt,
  canWarehouse,
  onDone,
  onSettled,
}: OrderBatchActionsProps): ReactElement | null {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const warehouses = useReferencePage<WarehouseOption>(
    'warehouses?status=active',
    canWarehouse && canIssue,
  );
  const [kind, setKind] = useState<BatchKind>();
  const [warehouseId, setWarehouseId] = useState<string>();
  const [date, setDate] = useState(today);
  const [amounts, setAmounts] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  if (orders.length === 0) return null;

  // 旧系统原文：合并收款时所选订单必须同币种（功能清单 :464）。
  const currencies = new Set(orders.map((order) => order.currencyCode).filter(Boolean));
  const mixedCurrency = kind === 'receipt' && currencies.size > 1;
  const warehouseOptions = (warehouses.items ?? []).map((warehouse) => ({
    value: warehouse.id,
    label: `${warehouse.code} ${warehouse.name}`,
  }));

  const open = (next: BatchKind): void => {
    setKind(next);
    setWarehouseId(undefined);
    setDate(today());
    setAmounts(Object.fromEntries(orders.map((order) => [order.id, openAmount(order, next)])));
    setError(undefined);
  };
  const close = (): void => {
    if (busy) return;
    setKind(undefined);
    setError(undefined);
  };

  const submit = async (): Promise<void> => {
    if (kind === undefined || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      if (kind === 'issue') {
        if (warehouseId === undefined) return;
        // 现有端点是「一张订单 → 一张草稿出库单」；批量只做并发，不新增端点。
        const results = await Promise.allSettled(
          orders.map((order) => client.make(order.id, { warehouseId, lines: [] })),
        );
        // 按下标判定，成功与失败的订单都保持勾选的原顺序，不被完成先后打乱。
        const succeededOrders = orders.filter((_order, index) =>
          results[index]?.status === 'fulfilled',
        );
        const failedOrders = orders.filter((_order, index) =>
          results[index]?.status === 'rejected',
        );
        const succeeded = succeededOrders.length;
        if (failedOrders.length > 0) {
          const rows = failedOrders.map((order) => order.orderNo).join('、');
          // 成功的已经建了单，必须让用户知道张数；失败的列出来，勾选留着供重试。
          toaster.show({
            type: 'warning',
            title: t('salesOrders.batch.issuedPartial', {
              succeeded: String(succeeded),
              failed: String(failedOrders.length),
            }),
            description: t('salesOrders.batch.issueFailedRows', { rows }),
          });
          setError(t('salesOrders.batch.issueFailedRows', { rows }));
          // 不能 onDone()（那会清掉整组勾选，用户丢掉失败那几张）。
          // 只撤掉已成功的勾选：服务端草稿单也算「已发」，用户再点一次会重复建单。
          onSettled?.(succeededOrders.map((order) => order.id));
          return;
        }
        toaster.show({
          type: 'success',
          title: t('salesOrders.batch.issued', { count: String(succeeded) }),
        });
      } else {
        const lines = orders.map((order) => ({
          salesOrderId: order.id,
          amount: Number(amounts[order.id] ?? 0),
        }));
        if (kind === 'invoice') {
          await api.request({
            path: 'sale-invoice-records',
            method: 'POST',
            json: { invoiceDate: date, bindMode: 'sales_order', lines },
          });
          toaster.show({ type: 'success', title: t('salesOrders.batch.invoiced') });
        } else {
          await api.request({
            path: 'income-records',
            method: 'POST',
            json: { incomeDate: date, bindMode: 'sales_order', lines },
          });
          toaster.show({ type: 'success', title: t('salesOrders.batch.received') });
        }
      }
      setKind(undefined);
      onDone();
    } catch (next) {
      setError(errorText(next, t));
    } finally {
      setBusy(false);
    }
  };

  const disabled = busy || mixedCurrency || (kind === 'issue' && warehouseId === undefined);
  const description = kind === 'issue'
    ? t('salesOrders.batch.issueDescription')
    : kind === 'invoice'
      ? t('salesOrders.batch.invoiceDescription')
      : t('salesOrders.batch.receiptDescription');

  return (
    <div
      data-testid='sales-order-batch-count'
      className='flex flex-wrap items-center gap-2'
    >
      <span className='text-sm text-muted-foreground'>
        {t('salesOrders.batch.selected', { count: String(orders.length) })}
      </span>
      {canIssue ? (
        <Button size='sm' variant='outline' data-testid='batch-issue' onClick={() => open('issue')}>
          {t('salesOrders.batch.issue')}
        </Button>
      ) : null}
      {canInvoice ? (
        <Button size='sm' variant='outline' data-testid='batch-invoice' onClick={() => open('invoice')}>
          {t('salesOrders.batch.invoice')}
        </Button>
      ) : null}
      {canReceipt ? (
        <Button size='sm' variant='outline' data-testid='batch-receipt' onClick={() => open('receipt')}>
          {t('salesOrders.batch.receipt')}
        </Button>
      ) : null}
      <Dialog
        open={kind !== undefined}
        onOpenChange={(next) => {
          if (!next) close();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {kind === 'issue'
                ? t('salesOrders.batch.issue')
                : kind === 'invoice'
                  ? t('salesOrders.batch.invoice')
                  : t('salesOrders.batch.receipt')}
            </DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <div className='flex flex-col gap-3'>
            {kind === 'issue' ? (
              <Select
                items={warehouseOptions}
                value={warehouseId ?? ''}
                onValueChange={(value) => setWarehouseId(String(value))}
              >
                <SelectTrigger size='sm' aria-label={t('salesOrders.batch.warehouse')}>
                  <SelectValue placeholder={t('salesOrders.batch.chooseWarehouse')} />
                </SelectTrigger>
                <SelectContent>
                  {warehouseOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <>
                <DatePicker
                  ariaLabel={t('salesOrders.batch.date')}
                  value={date}
                  disabled={busy}
                  onChange={setDate}
                />
                {orders.map((order) => (
                  <AmountField
                    key={order.id}
                    label={t('salesOrders.batch.amountFor', { name: order.orderNo })}
                    value={amounts[order.id] ?? ''}
                    min={0}
                    disabled={busy}
                    rangeError={t('salesOrders.batch.amountRange')}
                    onChange={(value) =>
                      setAmounts((current) => ({ ...current, [order.id]: value }))
                    }
                  />
                ))}
                {mixedCurrency ? (
                  <span role='alert' className='text-sm text-destructive'>
                    {t('salesOrders.batch.currencyMixed')}
                  </span>
                ) : null}
              </>
            )}
            {error ? (
              <span role='alert' className='text-sm text-destructive'>
                {error}
              </span>
            ) : null}
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' disabled={busy} onClick={close}>
              {t('salesOrders.batch.cancel')}
            </Button>
            <Button
              type='button'
              disabled={disabled}
              data-testid='sales-order-batch-submit'
              onClick={() => void submit()}
            >
              {t('salesOrders.batch.submit')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
