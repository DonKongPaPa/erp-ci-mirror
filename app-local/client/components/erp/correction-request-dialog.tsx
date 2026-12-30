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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';
import { Textarea } from '#components/ui/textarea';

import { DateField } from './date-field.js';
import { NumberField } from './number-field.js';
import { SelectField } from './page-fields.js';
import { errorText } from './messages.js';
import {
  DOCUMENT_CORRECTION_RESOURCE,
  correctableFieldsOf,
  type CorrectionDetail,
  type CorrectionFieldSpec,
} from './correction-shared.js';

interface DetailRow {
  readonly id: string;
  /** 选中的字段键；空表示还没选。 */
  readonly fieldKey: string;
  readonly after: string;
}

const emptyRow = (): DetailRow => ({
  id: createUuid(),
  fieldKey: '',
  after: '',
});

/** 「改前」是系统已知的，不让人抄；空值给空串，不显示 `null`。 */
const beforeText = (field: CorrectionFieldSpec): string =>
  field.rawValue === null || field.rawValue === '' ? '' : String(field.rawValue);

/**
 * 单据详情单号旁的「申请更正」。权限取自业务资源 `documentCorrections.request`；
 * 单据还处于草稿 / 可改状态时调用方不传 `editable=false`，这里也不显示按钮。
 * 字段清单由调用方从详情的 `DetailField` 派生：用户选中文标签，系统带出当前值，
 * 「改后」按字段类型给控件；明细行暂不支持（后端白名单会裁掉嵌套路径的改前改后）。
 */
export function CorrectionRequestButton({
  docType,
  docId,
  editable = false,
  fields,
  onSubmitted,
}: {
  readonly docType: string;
  readonly docId: string;
  /** 单据还能直接改时不给按钮（设计：可改状态不许发起）。 */
  readonly editable?: boolean;
  /** 可更正的表头字段；不传则没有可选项。 */
  readonly fields?: readonly CorrectionFieldSpec[];
  readonly onSubmitted?: () => void;
}): ReactElement | null {
  const { t } = useTranslation();
  const request = useCan({
    resource: DOCUMENT_CORRECTION_RESOURCE,
    action: 'request',
  });
  const [open, setOpen] = useState(false);
  const available = correctableFieldsOf(docType, fields ?? []);
  const done = (): void => {
    setOpen(false);
    onSubmitted?.();
  };
  if (!request.can || editable || available.length === 0) return null;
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
          fields={available}
          onDone={done}
        />
      </Dialog>
    </>
  );
}

function CorrectionRequestContent({
  docType,
  docId,
  fields,
  onDone,
}: {
  readonly docType: string;
  readonly docId: string;
  readonly fields: readonly CorrectionFieldSpec[];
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

  const fieldOf = (row: DetailRow): CorrectionFieldSpec | undefined =>
    fields.find((field) => field.fieldKey === row.fieldKey);

  const changeField = (index: number, fieldKey: string): void => {
    setRows((old) =>
      old.map((row, i) =>
        i === index ? { ...row, fieldKey, after: '' } : row,
      ),
    );
    if (errors.details) setErrors((old) => ({ ...old, details: undefined }));
  };

  const changeAfter = (index: number, after: string): void => {
    setRows((old) => old.map((row, i) => (i === index ? { ...row, after } : row)));
  };

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    const found: { reason?: string; details?: string } = {};
    if (!reason.trim()) found.reason = t('documentCorrections.request.reasonRequired');
    if (rows.length === 0) found.details = t('documentCorrections.request.detailRequired');
    else if (rows.some((row) => fieldOf(row) === undefined))
      found.details = t('documentCorrections.request.detailFieldRequired');
    setErrors(found);
    if (found.reason || found.details) return;

    const details: readonly CorrectionDetail[] = rows.map((row) => {
      const field = fieldOf(row) as CorrectionFieldSpec;
      return {
        field: field.fieldKey,
        before: beforeText(field),
        after: row.after,
      };
    });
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
            {rows.map((row, index) => {
              const field = fieldOf(row);
              const afterId = `${formId}-after-${index}`;
              return (
                <div
                  key={row.id}
                  data-testid='correction-detail-row'
                  className='grid gap-2 rounded-lg border border-border p-3 sm:grid-cols-[1fr_1fr_1fr_auto]'
                >
                  <div className='flex min-w-0 flex-col gap-1'>
                    <Label htmlFor={`${formId}-field-${index}`}>
                      {t('documentCorrections.request.field')}
                    </Label>
                    <Select
                      value={row.fieldKey || null}
                      onValueChange={(next) => changeField(index, next ?? '')}
                      items={fields.map((item) => ({
                        value: item.fieldKey,
                        label: item.label,
                      }))}
                    >
                      <SelectTrigger
                        id={`${formId}-field-${index}`}
                        aria-label={t('documentCorrections.request.field')}
                        className='w-full'
                      >
                        <SelectValue
                          placeholder={t('documentCorrections.request.fieldPlaceholder')}
                        />
                      </SelectTrigger>
                      <SelectContent>
                        {fields.map((item) => (
                          <SelectItem key={item.fieldKey} value={item.fieldKey}>
                            {item.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className='flex min-w-0 flex-col gap-1'>
                    <Label htmlFor={`${formId}-before-${index}`}>
                      {t('documentCorrections.request.before')}
                    </Label>
                    <Input
                      id={`${formId}-before-${index}`}
                      value={field === undefined ? '' : beforeText(field)}
                      readOnly
                      className='bg-muted'
                    />
                  </div>
                  <div className='flex min-w-0 flex-col gap-1'>
                    {field === undefined ? (
                      <>
                        <Label htmlFor={afterId}>
                          {t('documentCorrections.request.after')}
                        </Label>
                        <Input id={afterId} value='' readOnly disabled />
                      </>
                    ) : field.fieldType === 'date' ? (
                      <DateField
                        id={afterId}
                        label={t('documentCorrections.request.after')}
                        value={row.after}
                        onChange={(next) => changeAfter(index, next)}
                      />
                    ) : field.fieldType === 'number' ? (
                      <NumberField
                        id={afterId}
                        label={t('documentCorrections.request.after')}
                        value={row.after}
                        onChange={(next) => changeAfter(index, next)}
                      />
                    ) : field.fieldType === 'select' ? (
                      <SelectField
                        id={afterId}
                        label={t('documentCorrections.request.after')}
                        value={row.after}
                        onChange={(next) => changeAfter(index, next)}
                        options={field.options ?? []}
                        placeholder={t('documentCorrections.request.afterPlaceholder')}
                      />
                    ) : (
                      <>
                        <Label htmlFor={afterId}>
                          {t('documentCorrections.request.after')}
                        </Label>
                        <Input
                          id={afterId}
                          value={row.after}
                          onChange={(event) => changeAfter(index, event.target.value)}
                        />
                      </>
                    )}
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
              );
            })}
            {errors.details ? (
              <p role='alert' className='text-sm text-destructive'>
                {errors.details}
              </p>
            ) : null}
            <div role='note' className='flex flex-col gap-1 text-sm text-muted-foreground'>
              <p>{t('documentCorrections.request.detailNotSupported')}</p>
              <p>{t('documentCorrections.request.fieldLimits')}</p>
            </div>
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
