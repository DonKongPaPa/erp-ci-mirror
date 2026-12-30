import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { PlusIcon } from 'lucide-react';
import { useMemo, useState, type FormEvent, type ReactElement } from 'react';

import { ActionGlyph } from '#components/action-glyph';
import { DocumentSection } from '#components/erp/document';
import { useEntityList } from '#components/erp/list-state';
import { VoidReasonDialog } from '#components/erp/void-reason-dialog';
import { Alert, AlertDescription } from '#components/ui/alert';
import { PendingButton } from '#components/pending-button';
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

import { today } from '../orders/model.js';
import {
  InspectionsClient,
  type InspectionSummary,
  type InspectionVerdict,
} from '../inspections/client.js';
import {
  inspectionErrorText,
  inspectionViolationFields,
} from '../inspections/errors.js';
import {
  InspectionSceneBadge,
  InspectionStatusBadge,
} from '../inspections/fields.js';
import { INSPECTIONS_RESOURCE } from '../inspections/page-id.js';
import type { WorkOrder, WorkOrderOperation } from './model.js';

/**
 * R-070 加片二：工单详情里的 IPQC 区块。只读用 inspectionOrders.view，
 * 新建（建完即完成）用 create，作废用 void；动作按会话实际持有的权限显隐，不按角色名猜。
 * 判定 fail 只记结果，不回写工单状态、不阻断工单流转。
 */
export function WorkOrderIpqcBlock({
  workOrderId,
  workOrder,
}: {
  readonly workOrderId: string;
  readonly workOrder: WorkOrder;
}): ReactElement | null {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new InspectionsClient(api), [api]);
  const view = useCan({ resource: INSPECTIONS_RESOURCE, action: 'view' });
  const create = useCan({ resource: INSPECTIONS_RESOURCE, action: 'create' });
  const voiding = useCan({ resource: INSPECTIONS_RESOURCE, action: 'void' });
  const list = useEntityList<InspectionSummary>({
    path: 'inspections',
    fixed: { scene: 'ipqc', workOrderId },
    searchable: false,
    enabled: Boolean(workOrderId) && view.can,
    pending: view.isPending,
  });
  const [creating, setCreating] = useState(false);
  const [voidTarget, setVoidTarget] = useState<InspectionSummary>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  if (!view.can || !workOrderId) return null;

  const voidOne = async (row: InspectionSummary, reason: string): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      await client.void(row.id, reason);
      toaster.show({
        type: 'success',
        title: t('inspections.toasts.voided', { name: row.docNo }),
      });
      setVoidTarget(undefined);
    } catch (cause) {
      setError(inspectionErrorText(cause, t));
    } finally {
      setBusy(false);
      list.reload();
    }
  };

  return (
    <DocumentSection title={t('workOrders.ipqc.title')}>
      <ul className='flex flex-col gap-2'>
        {list.rows.map((row) => (
          <li
            key={row.id}
            className='flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-3 text-sm'
          >
            <span className='font-medium tabular-nums'>{row.docNo}</span>
            <InspectionSceneBadge scene={row.scene ?? 'iqc'} />
            <InspectionStatusBadge status={row.status} />
            <span className='text-muted-foreground'>
              {t('inspections.fields.verdict')}:{' '}
              {row.verdict === 'fail'
                ? t('inspections.verdict.fail')
                : row.verdict === 'pass'
                  ? t('inspections.verdict.pass')
                  : '—'}
            </span>
            {row.verdict === 'fail' ? (
              <span className='text-muted-foreground'>
                {t('workOrders.ipqc.nonBlocking')}
              </span>
            ) : null}
            {voiding.can && row.status === 'pending' ? (
              <Button
                variant='outline'
                size='sm'
                disabled={busy}
                onClick={() => setVoidTarget(row)}
              >
                <ActionGlyph action='void' />
                {t('inspections.actions.void')}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {list.rows.length === 0 && !list.loading ? (
        <p className='text-sm text-muted-foreground'>
          {t('workOrders.ipqc.empty')}
        </p>
      ) : null}
      {error ? (
        <p role='alert' className='text-sm text-destructive'>
          {error}
        </p>
      ) : null}
      {create.can ? (
        <div className='pt-3'>
          <Button variant='outline' size='sm' onClick={() => setCreating(true)}>
            <PlusIcon data-icon='inline-start' aria-hidden='true' />
            {t('workOrders.ipqc.new')}
          </Button>
        </div>
      ) : null}
      {creating ? (
        <IpqcCreateDialog
          workOrder={workOrder}
          client={client}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            list.reload();
          }}
        />
      ) : null}
      <VoidReasonDialog
        open={voidTarget !== undefined}
        summary={voidTarget?.docNo ?? ''}
        error={error ? <span role='alert'>{error}</span> : undefined}
        busy={busy}
        onCancel={() => setVoidTarget(undefined)}
        onConfirm={(reason) => {
          if (voidTarget) void voidOne(voidTarget, reason);
        }}
      />
    </DocumentSection>
  );
}

function IpqcCreateDialog({
  workOrder,
  client,
  onClose,
  onCreated,
}: {
  readonly workOrder: WorkOrder;
  readonly client: InspectionsClient;
  readonly onClose: () => void;
  readonly onCreated: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const toaster = useToaster();
  const operations: readonly WorkOrderOperation[] = workOrder.operations ?? [];
  const [operationId, setOperationId] = useState('');
  const [inspectionQty, setInspectionQty] = useState('');
  const [qualifiedQty, setQualifiedQty] = useState('');
  const [verdict, setVerdict] = useState<InspectionVerdict>('pass');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const choices = operations.map((op) => ({
    value: op.id,
    label: `${op.operation?.code ?? op.operationId} ${op.operation?.name ?? ''}`.trim(),
  }));
  const verdicts: readonly InspectionVerdict[] = ['pass', 'fail'];

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    const inspected = Number(inspectionQty);
    const qualified = Number(qualifiedQty);
    setFieldErrors({});
    if (!operationId || !(inspected > 0) || !(qualified >= 0) || qualified > inspected) {
      setError(t('workOrders.ipqc.invalid'));
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const created = await client.create({
        inspectionDate: today(),
        scene: 'ipqc',
        sourceId: workOrder.id,
        verdict,
        // purchaseOrderId 是 IQC 专用键：IPQC 场景整键不传；传空串会被服务端判 too_small。
        fileIds: [],
        lines: [{
          itemId: workOrder.productId,
          inspectionTypeCode: 'full',
          receivedQty: inspected,
          inspectionQty: inspected,
          qualifiedQty: qualified,
          samplingQty: 0,
          samplingQualifiedQty: 0,
          workOrderOperationId: operationId,
        }],
      });
      await client.complete(created.id);
      toaster.show({
        type: 'success',
        title: t('inspections.toasts.created', { name: created.docNo }),
      });
      onCreated();
    } catch (cause) {
      setError(inspectionErrorText(cause, t));
      // 校验错误只把字段名映射到本对话框的控件，英文 description 不显示。
      const fields = inspectionViolationFields(cause);
      const has = (name: string): boolean =>
        [...fields].some((field) =>
          field === name || field.endsWith(`.${name}`) || field.endsWith(`[${name}]`),
        );
      const next: Record<string, string> = {};
      if (has('workOrderOperationId') || has('operationId'))
        next.operationId = t('inspections.errors.operationRequired');
      if (has('inspectionQty')) next.inspectionQty = t('inspections.errors.qtyInvalid');
      if (has('qualifiedQty')) next.qualifiedQty = t('inspections.errors.qtyInvalid');
      if (has('verdict')) next.verdict = t('inspections.errors.verdictInvalid');
      setFieldErrors(next);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('workOrders.ipqc.newTitle')}</DialogTitle>
          <DialogDescription>{t('workOrders.ipqc.newDescription')}</DialogDescription>
        </DialogHeader>
        <form className='flex flex-col gap-4' onSubmit={(event) => void submit(event)}>
          {error ? (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <label className='flex flex-col gap-1.5 text-sm'>
            {t('workOrders.ipqc.operation')}
            <Select value={operationId} onValueChange={(value) => setOperationId(value ?? '')}>
              <SelectTrigger aria-label={t('workOrders.ipqc.operation')} className='w-full'>
                <SelectValue placeholder={t('workOrders.ipqc.chooseOperation')} />
              </SelectTrigger>
              <SelectContent>
                {choices.map((choice) => (
                  <SelectItem key={choice.value} value={choice.value}>
                    {choice.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {fieldErrors.operationId ? (
              <p className='text-xs text-destructive'>{fieldErrors.operationId}</p>
            ) : null}
          </label>
          <label className='flex flex-col gap-1.5 text-sm'>
            {t('workOrders.ipqc.inspectionQty')}
            <Input
              type='number'
              inputMode='decimal'
              aria-label={t('workOrders.ipqc.inspectionQty')}
              value={inspectionQty}
              onChange={(event) => setInspectionQty(event.target.value)}
            />
            {fieldErrors.inspectionQty ? (
              <p className='text-xs text-destructive'>{fieldErrors.inspectionQty}</p>
            ) : null}
          </label>
          <label className='flex flex-col gap-1.5 text-sm'>
            {t('workOrders.ipqc.qualifiedQty')}
            <Input
              type='number'
              inputMode='decimal'
              aria-label={t('workOrders.ipqc.qualifiedQty')}
              value={qualifiedQty}
              onChange={(event) => setQualifiedQty(event.target.value)}
            />
            {fieldErrors.qualifiedQty ? (
              <p className='text-xs text-destructive'>{fieldErrors.qualifiedQty}</p>
            ) : null}
          </label>
          <label className='flex flex-col gap-1.5 text-sm'>
            {t('inspections.fields.verdict')}
            <Select value={verdict} onValueChange={(value) => setVerdict(value as InspectionVerdict)}>
              <SelectTrigger aria-label={t('inspections.fields.verdict')} className='w-full'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {verdicts.map((one) => (
                  <SelectItem key={one} value={one}>
                    {t(`inspections.verdict.${one}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {fieldErrors.verdict ? (
              <p className='text-xs text-destructive'>{fieldErrors.verdict}</p>
            ) : null}
          </label>
          {verdict === 'fail' ? (
            <p className='text-sm text-muted-foreground'>
              {t('workOrders.ipqc.nonBlocking')}
            </p>
          ) : null}
          <div className='flex justify-end gap-2'>
            <Button type='button' variant='outline' disabled={busy} onClick={onClose}>
              {t('actions.cancel')}
            </Button>
            <PendingButton type='submit' busy={busy}>
              {t('workOrders.ipqc.submit')}
            </PendingButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
