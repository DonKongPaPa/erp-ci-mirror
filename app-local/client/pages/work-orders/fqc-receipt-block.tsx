import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { Link } from 'react-router';
import { useMemo, useState, type ReactElement } from 'react';

import { ActionGlyph } from '#components/action-glyph';
import { PendingButton } from '#components/pending-button';
import { DocumentSection } from '#components/erp/document';
import { useOptionPage } from '#components/erp/options';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '#components/ui/alert-dialog';
import { Button } from '#components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';

import { WorkOrdersClient } from './client.js';
import { workOrderErrorText, type WorkOrder } from './model.js';

interface WarehouseOption {
  readonly id: string;
  readonly name: string;
  readonly status?: string;
}

/**
 * R-099：工单详情的完工检验与入库区块。
 * 只在「末道工序已报工过账、还没入库、还没检验」时可点「完工检验并入库」；
 * 做完后列出关联的 FQC 检验单与生产入库单链接。
 * R-155 S6：区块在详情带摘要时始终渲染；不能操作时逐条列出缺项码（只读信息，权限仍由服务端守）。
 */
export function WorkOrderFqcReceiptBlock({
  workOrder,
  onDone,
}: {
  readonly workOrder: WorkOrder;
  readonly onDone: () => void;
}): ReactElement | null {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new WorkOrdersClient(api), [api]);
  const fqcAndReceive = useCan({
    resource: { type: 'composite', id: 'workOrders' },
    action: 'fqcAndReceive',
  });
  const warehouseView = useCan({
    resource: { type: 'composite', id: 'inventory' },
    action: 'warehouseView',
  });
  const [open, setOpen] = useState(false);
  const [warehouseId, setWarehouseId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const warehouses = useOptionPage<WarehouseOption>(
    'warehouses',
    open && warehouseView.can,
  );
  const choices = (warehouses.items ?? [])
    .filter((one) => one.status !== 'inactive')
    .map((one) => ({ value: one.id, label: one.name }));
  const summary = workOrder.fqcReceipt;
  if (summary === undefined) return null;
  const canAct = summary.ready && summary.blockers.length === 0 && fqcAndReceive.can;

  const submit = async (): Promise<void> => {
    if (busy || warehouseId === '') return;
    setBusy(true);
    setError(undefined);
    try {
      await client.fqcAndReceive(workOrder.id, { warehouseId });
      toaster.show({ type: 'success', title: t('workOrders.fqcReceipt.done') });
      setOpen(false);
      onDone();
    } catch (cause) {
      setError(workOrderErrorText(cause, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <DocumentSection title={t('workOrders.fqcReceipt.title')}>
        <div className='flex flex-col gap-3'>
          {summary.inspections.length > 0 ? (
            <div className='flex flex-col gap-1 text-sm'>
              <span className='font-medium'>{t('workOrders.fqcReceipt.inspections')}</span>
              <ul className='flex flex-col gap-1'>
                {summary.inspections.map((one) => (
                  <li key={one.id} className='wrap-anywhere'>
                    <Link
                      to={`/inspections/${encodeURIComponent(one.id)}`}
                      className='underline-offset-2 hover:underline'
                    >
                      {one.docNo}
                    </Link>
                    <span className='ml-2 text-muted-foreground'>
                      {t(`inspections.status.${one.status}`, { defaultValue: one.status })}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {summary.receipts.length > 0 ? (
            <div className='flex flex-col gap-1 text-sm'>
              <span className='font-medium'>{t('workOrders.fqcReceipt.receipts')}</span>
              <ul className='flex flex-col gap-1'>
                {summary.receipts.map((one) => (
                  <li key={one.id} className='wrap-anywhere'>
                    <Link
                      to={`/inbound-orders/${encodeURIComponent(one.id)}`}
                      className='underline-offset-2 hover:underline'
                    >
                      {one.docNo}
                    </Link>
                    <span className='ml-2 text-muted-foreground'>
                      {t(`stockDocs.status.${one.status}`, { defaultValue: one.status })}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {summary.blockers.length > 0 ? (
            <div className='flex flex-col gap-1'>
              {summary.blockers.map((code) => (
                <p key={code} role='status' className='text-sm text-muted-foreground'>
                  {t(`workOrders.fqcReceipt.blockers.${code}`)}
                </p>
              ))}
            </div>
          ) : null}
          {summary.blockers.length === 0 && !fqcAndReceive.isPending && !fqcAndReceive.can ? (
            <p role='status' className='text-sm text-muted-foreground'>
              {t('workOrders.fqcReceipt.noPermission')}
            </p>
          ) : null}
          {canAct ? (
            <div className='flex flex-wrap gap-2'>
              <Button
                variant='outline'
                onClick={() => {
                  setError(undefined);
                  setWarehouseId('');
                  setOpen(true);
                }}
              >
                <ActionGlyph action='create' />
                {t('workOrders.fqcReceipt.action')}
              </Button>
            </div>
          ) : null}
        </div>
      </DocumentSection>
      <AlertDialog
        open={open}
        onOpenChange={(value) => {
          if (!value && !busy) {
            setOpen(false);
            setError(undefined);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('workOrders.fqcReceipt.confirmTitle', { docNo: workOrder.docNo })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t('workOrders.fqcReceipt.confirmDescription')}
            </AlertDialogDescription>
            {error ? (
              <p role='alert' className='text-sm text-destructive'>
                {error}
              </p>
            ) : null}
          </AlertDialogHeader>
          <label className='flex flex-col gap-1.5 text-sm'>
            {t('workOrders.fqcReceipt.warehouse')}
            <Select
              items={choices}
              value={warehouseId || null}
              onValueChange={(value) => setWarehouseId(value ?? '')}
              disabled={busy || !warehouseView.can}
            >
              <SelectTrigger
                aria-label={t('workOrders.fqcReceipt.warehouse')}
                className='w-full'
              >
                <SelectValue placeholder={t('workOrders.fqcReceipt.chooseWarehouse')} />
              </SelectTrigger>
              <SelectContent>
                {choices.map((choice) => (
                  <SelectItem key={choice.value} value={choice.value}>
                    {choice.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {warehouses.error ? (
              <p role='alert' className='text-xs text-destructive'>
                {t('workOrders.fqcReceipt.warehouseLoadFailed')}
              </p>
            ) : null}
          </label>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t('actions.cancel')}</AlertDialogCancel>
            <PendingButton
              variant='destructive'
              busy={busy}
              pendingLabel={t('settings.saving')}
              disabled={warehouseId === ''}
              onClick={() => void submit()}
            >
              {busy
                ? t('settings.saving')
                : t('workOrders.fqcReceipt.confirmAction')}
            </PendingButton>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
