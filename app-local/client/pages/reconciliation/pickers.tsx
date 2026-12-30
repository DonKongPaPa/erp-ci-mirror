import { useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { useEffect, useMemo, useState, type ReactElement } from 'react';

import { FeedbackForm } from '#components/feedback-form';
import { Button } from '#components/ui/button';
import { Checkbox } from '#components/ui/checkbox';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from '#components/ui/dialog';
import { Input } from '#components/ui/input';

import { ReconciliationClient, type ReceivableOrder, type ReconOption, type SalesReturnOption, type SourceDoc } from './client.js';
import { formatAmount } from '../orders/model.js';
import type { ReconKind } from './kinds.js';
import { SALES_ORDERS_RESOURCE } from '../sales-orders/page-id.js';

/**
 * 建对账单时勾选已过账的单据。选中多个后一次加入草稿，金额仍由服务按快照摊开。
 * 端点走财务自己的窄读动作，没有明细、单价、经办人。
 */
export function SourceDocPicker({
  kind, open, onOpenChange, selected, onPick, sourceKind, partnerId,
}: {
  readonly kind: ReconKind;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly selected: readonly string[];
  readonly onPick: (ids: readonly string[], docs: readonly SourceDoc[]) => void;
  readonly sourceKind?: 'out' | 'in' | 'return';
  /** 当前表单选中的客户 / 供应商；服务端按它过滤来源单据。 */
  readonly partnerId?: string;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const effectiveKind = sourceKind ?? kind.sourceKind;
  const api = useApiClient();
  const client = useMemo(() => new ReconciliationClient(api), [api]);
  const view = useCan({ resource: kind.resource, action: 'view' });
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<readonly SourceDoc[]>([]);
  const [checked, setChecked] = useState<readonly string[]>([]);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open || !view.can) return;
    const controller = new AbortController();
    client.sourceDocs(effectiveKind, {
      q: query, ...(partnerId ? { partnerId } : {}), pageSize: 100,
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
  }, [open, view.can, client, effectiveKind, query, partnerId]);

  // 打开时按草稿已有的勾选初始化；不用 effect 同步 props，避免级联渲染。
  const changeOpen = (next: boolean): void => {
    if (next) setChecked(selected);
    onOpenChange(next);
  };

  const title = t(effectiveKind === 'out'
    ? 'reconciliation.pickOutbound'
    : effectiveKind === 'return' ? 'reconciliation.pickSalesReturnDoc' : 'reconciliation.pickInbound');
  const toggle = (id: string) => {
    setChecked((old) => old.includes(id) ? old.filter((one) => one !== id) : [...old, id]);
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent className='max-w-3xl'>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t(effectiveKind === 'return' ? 'reconciliation.appendReturnHint' : 'reconciliation.pickSourceHint')}</DialogDescription>
        </DialogHeader>
        <FeedbackForm
          className='flex gap-2'
          onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); setQuery(q.trim()); }}
        >
          <Input
            aria-label={t('reconciliation.pickSourceSearch')}
            placeholder={t('reconciliation.pickSourceSearch')}
            value={q}
            onChange={(event) => setQ(event.target.value)}
          />
          <Button type='submit' variant='outline'>{t('erp.list.filters')}</Button>
        </FeedbackForm>
        {error ? <p role='alert' className='text-sm text-destructive'>{error}</p> : null}
        {!view.can ? (
          <p role='status' className='text-sm text-muted-foreground'>{t('erp.errors.denied')}</p>
        ) : (
          <>
            <ul className='divide-y'>
              {rows.map((row) => (
                <li key={row.id} className='flex items-center gap-3 py-2'>
                  <Checkbox
                    checked={checked.includes(row.id)}
                    onCheckedChange={() => toggle(row.id)}
                    aria-label={t('reconciliation.pickSourceDoc', { docNo: row.docNo })}
                  />
                  <span className='font-medium tabular-nums'>{row.docNo}</span>
                  <span className='text-sm text-muted-foreground'>{row.docDate ?? ''}</span>
                  <span className='text-sm text-muted-foreground'>{row.partnerName ?? ''}</span>
                  {typeof row.amount === 'number' ? (
                    <span className='ml-auto text-sm tabular-nums'>{formatAmount(row.amount, locale)}</span>
                  ) : null}
                </li>
              ))}
            </ul>
            <Button
              type='button'
              onClick={() => {
                onPick(checked, rows.filter((row) => checked.includes(row.id)));
                changeOpen(false);
              }}
            >
              {t('reconciliation.addSelected')}
            </Button>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** R-138：退款登记选关联退货单，走财务已有的 salesReturns.financeView 窄读。 */
export function SalesReturnPicker({
  open, onOpenChange, onPick, customerId, salesOrderId,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPick: (option: SalesReturnOption) => void;
  readonly customerId?: string;
  readonly salesOrderId?: string;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const client = useMemo(() => new ReconciliationClient(api), [api]);
  const view = useCan({ resource: { type: 'composite', id: 'salesReturns' }, action: 'financeView' });
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<readonly SalesReturnOption[]>([]);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open || !view.can) return;
    const controller = new AbortController();
    client.salesReturnOptions({
      ...(customerId ? { customerId } : {}),
      ...(salesOrderId ? { salesOrderId } : {}),
      q: query, pageSize: 100,
    })
      .then((page) => {
        if (!controller.signal.aborted) { setError(undefined); setRows(page.items); }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setRows([]);
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      });
    return () => controller.abort();
  }, [open, view.can, client, customerId, salesOrderId, query]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='max-w-3xl'>
        <DialogHeader>
          <DialogTitle>{t('reconciliation.pickSalesReturn')}</DialogTitle>
          <DialogDescription>{t('reconciliation.pickReturnDocHint')}</DialogDescription>
        </DialogHeader>
        <FeedbackForm
          className='flex gap-2'
          onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); setQuery(q.trim()); }}
        >
          <Input
            aria-label={t('reconciliation.pickReturnDocSearch')}
            placeholder={t('reconciliation.pickReturnDocSearch')}
            value={q}
            onChange={(event) => setQ(event.target.value)}
          />
          <Button type='submit' variant='outline'>{t('erp.list.filters')}</Button>
        </FeedbackForm>
        {error ? <p role='alert' className='text-sm text-destructive'>{error}</p> : null}
        {!view.can ? (
          <p role='status' className='text-sm text-muted-foreground'>{t('erp.errors.denied')}</p>
        ) : (
          <ul className='divide-y'>
            {rows.map((row) => {
              const qty = row.lines.reduce((sum, line) => sum + line.qty, 0);
              return (
                <li key={row.id} className='flex flex-wrap items-center gap-3 py-2'>
                  <span className='font-medium tabular-nums'>{row.docNo}</span>
                  <span className='text-sm text-muted-foreground'>{row.returnDate ?? ''}</span>
                  <span className='text-sm tabular-nums'>{t('reconciliation.returnQty')} {qty}</span>
                  <span className='text-sm tabular-nums'>
                    {t('reconciliation.returnAmount')} {formatAmount(row.amount ?? 0, locale)}
                  </span>
                  <Button
                    size='sm' variant='outline' className='ml-auto'
                    aria-label={t('reconciliation.pickReturnDoc', { docNo: row.docNo })}
                    onClick={() => { onPick(row); onOpenChange(false); }}
                  >
                    {t('reconciliation.pick')}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** 收入/开票绑销售订单：只读八列头与客户摘要。 */
export function ReceivableOrderPicker({
  open, onOpenChange, onPick,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPick: (order: ReceivableOrder) => void;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const client = useMemo(() => new ReconciliationClient(api), [api]);
  const view = useCan({ resource: SALES_ORDERS_RESOURCE, action: 'financeView' });
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<readonly ReceivableOrder[]>([]);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open || !view.can) return;
    const controller = new AbortController();
    client.receivableOrders({ q: query, pageSize: 100 })
      .then((page) => {
        if (!controller.signal.aborted) { setError(undefined); setRows(page.items); }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setRows([]);
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      });
    return () => controller.abort();
  }, [open, view.can, client, query]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='max-w-3xl'>
        <DialogHeader>
          <DialogTitle>{t('reconciliation.pickSalesOrder')}</DialogTitle>
          <DialogDescription>{t('reconciliation.pickOrderHint')}</DialogDescription>
        </DialogHeader>
        <FeedbackForm
          className='flex gap-2'
          onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); setQuery(q.trim()); }}
        >
          <Input
            aria-label={t('reconciliation.pickOrderSearch')}
            placeholder={t('reconciliation.pickOrderSearch')}
            value={q}
            onChange={(event) => setQ(event.target.value)}
          />
          <Button type='submit' variant='outline'>{t('erp.list.filters')}</Button>
        </FeedbackForm>
        {error ? <p role='alert' className='text-sm text-destructive'>{error}</p> : null}
        {!view.can ? (
          <p role='status' className='text-sm text-muted-foreground'>{t('erp.errors.denied')}</p>
        ) : (
          <ul className='divide-y'>
            {rows.map((row) => (
              <li key={row.id} className='flex items-center gap-3 py-2'>
                <span className='font-medium tabular-nums'>{row.orderNo}</span>
                <span className='text-sm text-muted-foreground'>{row.customer?.name ?? ''}</span>
                <Button
                  size='sm' variant='outline' className='ml-auto'
                  aria-label={t('reconciliation.pickOrder', { orderNo: row.orderNo })}
                  onClick={() => { onPick(row); onOpenChange(false); }}
                >
                  {t('reconciliation.pick')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** 收入/开票绑对账单：只列已确认的，两列核销金额照服务端给的原样显示。 */
export function ReconPicker({
  apiBase, resourceId, open, onOpenChange, onPick,
}: {
  readonly apiBase: string;
  readonly resourceId: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPick: (option: ReconOption) => void;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const client = useMemo(() => new ReconciliationClient(api), [api]);
  const view = useCan({ resource: { type: 'composite', id: resourceId }, action: 'view' });
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<readonly ReconOption[]>([]);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open || !view.can) return;
    const controller = new AbortController();
    client.reconOptions(apiBase, { q: query, pageSize: 100 })
      .then((page) => {
        if (!controller.signal.aborted) { setError(undefined); setRows(page.items); }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setRows([]);
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      });
    return () => controller.abort();
  }, [open, view.can, client, apiBase, query]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='max-w-3xl'>
        <DialogHeader>
          <DialogTitle>{t('reconciliation.pickReconTitle')}</DialogTitle>
          <DialogDescription>{t('reconciliation.pickReconHint')}</DialogDescription>
        </DialogHeader>
        <FeedbackForm
          className='flex gap-2'
          onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); setQuery(q.trim()); }}
        >
          <Input
            aria-label={t('reconciliation.pickReconSearch')}
            placeholder={t('reconciliation.pickReconSearch')}
            value={q}
            onChange={(event) => setQ(event.target.value)}
          />
          <Button type='submit' variant='outline'>{t('erp.list.filters')}</Button>
        </FeedbackForm>
        {error ? <p role='alert' className='text-sm text-destructive'>{error}</p> : null}
        {!view.can ? (
          <p role='status' className='text-sm text-muted-foreground'>{t('erp.errors.denied')}</p>
        ) : (
          <ul className='divide-y'>
            {rows.map((row) => (
              <li key={row.id} className='flex flex-wrap items-center gap-3 py-2'>
                <span className='font-medium tabular-nums'>{row.docNo}</span>
                <span className='text-sm text-muted-foreground'>{row.reconDate}</span>
                <span className='text-sm text-muted-foreground'>{row.customer?.name ?? ''}</span>
                <span className='text-sm tabular-nums'>
                  {t('reconciliation.periodAmount')} {formatAmount(row.periodAmount, locale)}
                </span>
                <span className='text-sm tabular-nums'>
                  {t('reconciliation.reconciledIncomeAmount')} {formatAmount(row.reconciledIncomeAmount ?? 0, locale)}
                </span>
                <span className='text-sm tabular-nums'>
                  {t('reconciliation.reconciledInvoiceAmount')} {formatAmount(row.reconciledInvoiceAmount ?? 0, locale)}
                </span>
                <Button
                  size='sm' variant='outline' className='ml-auto'
                  aria-label={t('reconciliation.pickReconDoc', { docNo: row.docNo })}
                  onClick={() => { onPick(row); onOpenChange(false); }}
                >
                  {t('reconciliation.pick')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
