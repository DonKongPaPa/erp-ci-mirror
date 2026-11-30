import { createUuid, useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { FilePenLine } from 'lucide-react';
import {
  useId,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';

import { PendingButton } from '#components/pending-button';
import { Alert, AlertDescription } from '#components/ui/alert';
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
import { Label } from '#components/ui/label';
import { Textarea } from '#components/ui/textarea';

import { errorText } from './messages.js';
import {
  DOCUMENT_CORRECTION_RESOURCE,
  type CorrectionDetail,
} from './correction-shared.js';

interface DetailRow {
  readonly id: string;
  readonly field: string;
  readonly before: string;
  readonly after: string;
}

const emptyRow = (): DetailRow => ({
  id: createUuid(),
  field: '',
  before: '',
  after: '',
});

/**
 * 单据详情单号旁的「申请更正」。权限取自业务资源 `documentCorrections.request`；
 * 单据还处于草稿 / 可改状态时调用方不传 `editable=false`，这里也不显示按钮。
 * 它与共享的作废原因对话框同一风格：原因必填、明细至少一行，提交体严格四类键。
 */
export function CorrectionRequestButton({
  docType,
  docId,
  editable = false,
  onSubmitted,
}: {
  readonly docType: string;
  readonly docId: string;
  /** 单据还能直接改时不给按钮（设计：可改状态不许发起）。 */
  readonly editable?: boolean;
  readonly onSubmitted?: () => void;
}): ReactElement | null {
  const { t } = useTranslation();
  const request = useCan({
    resource: DOCUMENT_CORRECTION_RESOURCE,
    action: 'request',
  });
  const [open, setOpen] = useState(false);
  const done = (): void => {
    setOpen(false);
    onSubmitted?.();
  };
  if (!request.can || editable) return null;
  return (
    <>
      <Button
        size='sm'
        variant='outline'
        data-testid='correction-request-button'
        onClick={() => setOpen(true)}
      >
        <FilePenLine aria-hidden='true' />
        {t('documentCorrections.request.action')}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <CorrectionRequestContent
          docType={docType}
          docId={docId}
          onDone={done}
        />
      </Dialog>
    </>
  );
}

function CorrectionRequestContent({
  docType,
  docId,
  onDone,
}: {
  readonly docType: string;
  readonly docId: string;
  readonly onDone: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const formId = useId();
  const [reason, setReason] = useState('');
  const [rows, setRows] = useState<readonly DetailRow[]>(() => [emptyRow()]);
  const [errors, setErrors] = useState<{
    readonly reason?: string;
    readonly details?: string;
  }>({});
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const changeRow = (index: number, key: keyof DetailRow, value: string): void => {
    setRows((old) => old.map((row, i) => (i === index ? { ...row, [key]: value } : row)));
    if (errors.details) setErrors((old) => ({ ...old, details: undefined }));
  };

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    const found: { reason?: string; details?: string } = {};
    if (!reason.trim()) found.reason = t('documentCorrections.request.reasonRequired');
    if (rows.length === 0) found.details = t('documentCorrections.request.detailRequired');
    else if (rows.some((row) => !row.field.trim()))
      found.details = t('documentCorrections.request.detailFieldRequired');
    setErrors(found);
    if (found.reason || found.details) return;

    const details: readonly CorrectionDetail[] = rows.map((row) => ({
      field: row.field.trim(),
      before: row.before,
      after: row.after,
    }));
    setBusy(true);
    setError(undefined);
    try {
      await api.request({
        path: 'document-corrections',
        method: 'POST',
        json: { docType, docId, reason: reason.trim(), details },
        headers: { 'Idempotency-Key': createUuid() },
      });
      toaster.show({
        type: 'success',
        title: t('documentCorrections.request.submitted'),
      });
      onDone();
    } catch (next) {
      setError(errorText(next, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogContent className='flex flex-col overflow-hidden sm:max-w-2xl'>
      <DialogHeader className='shrink-0'>
        <DialogTitle>{t('documentCorrections.request.title')}</DialogTitle>
        <DialogDescription>
          {t('documentCorrections.request.description')}
        </DialogDescription>
      </DialogHeader>
      <form
        id={formId}
        onSubmit={(event) => void submit(event)}
        className='-mx-6 min-h-0 flex-1 overflow-y-auto px-6'
      >
        <div className='flex flex-col gap-4'>
          {error ? (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <div className='flex flex-col gap-1.5'>
            <Label htmlFor={`${formId}-reason`}>
              {t('documentCorrections.fields.reason')}
            </Label>
            <Textarea
              id={`${formId}-reason`}
              value={reason}
              rows={3}
              aria-invalid={Boolean(errors.reason)}
              onChange={(event) => {
                setReason(event.target.value);
                if (errors.reason) setErrors((old) => ({ ...old, reason: undefined }));
              }}
            />
            {errors.reason ? (
              <p role='alert' className='text-sm text-destructive'>
                {errors.reason}
              </p>
            ) : null}
          </div>
          <fieldset className='flex flex-col gap-2'>
            <legend className='text-sm font-medium'>
              {t('documentCorrections.fields.details')}
            </legend>
            {rows.map((row, index) => (
              <div
                key={row.id}
                data-testid='correction-detail-row'
                className='grid gap-2 rounded-lg border border-border p-3 sm:grid-cols-[1fr_1fr_1fr_auto]'
              >
                <div className='flex flex-col gap-1'>
                  <Label htmlFor={`${formId}-field-${index}`}>
                    {t('documentCorrections.request.field')}
                  </Label>
                  <Input
                    id={`${formId}-field-${index}`}
                    value={row.field}
                    onChange={(event) => changeRow(index, 'field', event.target.value)}
                  />
                </div>
                <div className='flex flex-col gap-1'>
                  <Label htmlFor={`${formId}-before-${index}`}>
                    {t('documentCorrections.request.before')}
                  </Label>
                  <Input
                    id={`${formId}-before-${index}`}
                    value={row.before}
                    onChange={(event) => changeRow(index, 'before', event.target.value)}
                  />
                </div>
                <div className='flex flex-col gap-1'>
                  <Label htmlFor={`${formId}-after-${index}`}>
                    {t('documentCorrections.request.after')}
                  </Label>
                  <Input
                    id={`${formId}-after-${index}`}
                    value={row.after}
                    onChange={(event) => changeRow(index, 'after', event.target.value)}
                  />
                </div>
                <Button
                  type='button'
                  variant='outline'
                  size='sm'
                  className='self-end'
                  aria-label={t('documentCorrections.request.removeRow', { row: index + 1 })}
                  disabled={rows.length <= 1}
                  onClick={() =>
                    setRows((old) => old.filter((_, i) => i !== index))
                  }
                >
                  {t('actions.cancel')}
                </Button>
              </div>
            ))}
            {errors.details ? (
              <p role='alert' className='text-sm text-destructive'>
                {errors.details}
              </p>
            ) : null}
            <Button
              type='button'
              variant='outline'
              size='sm'
              className='w-fit'
              onClick={() => setRows((old) => [...old, emptyRow()])}
            >
              {t('documentCorrections.request.addRow')}
            </Button>
          </fieldset>
        </div>
      </form>
      <DialogFooter className='shrink-0'>
        <Button variant='outline' disabled={busy} onClick={onDone}>
          {t('actions.cancel')}
        </Button>
        <PendingButton type='submit' form={formId} busy={busy}>
          {t('documentCorrections.request.submit')}
        </PendingButton>
      </DialogFooter>
    </DialogContent>
  );
}
