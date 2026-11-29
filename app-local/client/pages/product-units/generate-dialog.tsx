import { useApiClient, useToaster } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useEffect, useMemo, useState, type ReactElement } from 'react';

import { errorText } from '#components/erp/messages';
import { PendingButton } from '#components/pending-button';
import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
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

import { ProductUnitsClient } from './client.js';

interface OrderOption {
  readonly id: string;
  readonly docNo: string;
  readonly status: string;
}

const GENERATABLE = new Set(['online', 'completed']);
const SELECT_CONTENT_CLASS =
  'w-auto max-w-[min(var(--container-sm),var(--available-width))] min-w-(--anchor-width) [&_[data-slot=select-item]>:first-child]:whitespace-normal';

/**
 * 按工单生成单台码。工单只列上线或完成的单号与状态；数量交给服务端在事务里
 * 重查计划余量，前端只做正整数校验，不自己算可生成数。
 */
export function GenerateUnitsDialog({
  open,
  onOpenChange,
  workOrderId,
  onGenerated,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly workOrderId?: string;
  readonly onGenerated: (codes: readonly string[]) => void;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new ProductUnitsClient(api), [api]);
  const [orders, setOrders] = useState<readonly OrderOption[]>([]);
  const [picked, setPicked] = useState(workOrderId ?? '');
  const [qty, setQty] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || workOrderId !== undefined) return;
    const controller = new AbortController();
    void api
      .request<{ items: readonly OrderOption[] }>({
        path: 'work-orders?page=1&pageSize=100',
        signal: controller.signal,
      })
      .then((page) => {
        if (!controller.signal.aborted)
          setOrders(page.items.filter((order) => GENERATABLE.has(order.status)));
      })
      .catch(() => {
        if (!controller.signal.aborted) setOrders([]);
      });
    return () => controller.abort();
  }, [open, workOrderId, api]);

  const submit = async (): Promise<void> => {
    const count = Number(qty);
    if (!Number.isSafeInteger(count) || count <= 0) {
      setError(t('productUnits.generate.invalidQty'));
      return;
    }
    const target = workOrderId ?? picked;
    if (target === '') {
      setError(t('productUnits.generate.invalidQty'));
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const result = await client.generate(target, count);
      toaster.show({
        type: 'success',
        title: t('productUnits.toasts.generated', { count: result.codes.length }),
      });
      setQty('');
      onGenerated(result.codes);
      onOpenChange(false);
    } catch (cause) {
      setError(errorText(cause, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('productUnits.generate.title')}</DialogTitle>
          <DialogDescription>{t('productUnits.generate.hint')}</DialogDescription>
        </DialogHeader>
        {error ? (
          <p role='alert' className='text-sm text-destructive'>
            {error}
          </p>
        ) : null}
        <div className='flex flex-col gap-4'>
          {workOrderId === undefined ? (
            <label className='flex flex-col gap-1.5'>
              <span className='text-sm font-medium'>
                {t('productUnits.generate.workOrder')}
              </span>
              <Select value={picked} onValueChange={(next) => setPicked(String(next))}>
                <SelectTrigger
                  className='w-full'
                  aria-label={t('productUnits.generate.workOrder')}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className={SELECT_CONTENT_CLASS}>
                  {orders.map((order) => (
                    <SelectItem key={order.id} value={order.id}>
                      {order.docNo}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
          ) : null}
          <label className='flex flex-col gap-1.5'>
            <span className='text-sm font-medium'>
              {t('productUnits.generate.qty')}
            </span>
            <Input
              type='number'
              min={1}
              step={1}
              aria-label={t('productUnits.generate.qty')}
              value={qty}
              onChange={(event) => setQty(event.target.value)}
            />
          </label>
        </div>
        <DialogFooter>
          <Button variant='outline' onClick={() => onOpenChange(false)}>
            {t('productUnits.actions.cancel')}
          </Button>
          <PendingButton busy={busy} action='create' onClick={() => void submit()}>
            {t('productUnits.generate.submit')}
          </PendingButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
