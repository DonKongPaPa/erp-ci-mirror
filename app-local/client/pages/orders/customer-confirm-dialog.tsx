import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState, type ReactElement, type ReactNode } from 'react';

import { DateField } from '#components/erp/date-field';
import type { DocFile } from '#components/erp/doc-files';
import { DocFilesPanel } from '#components/erp/doc-files-panel';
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
import { Textarea } from '#components/ui/textarea';
import { TimeField } from '#components/ui/time-field';

import type { CustomerConfirmationInput } from './client.js';
import {
  CONFIRM_METHODS,
  NOT_CONFIRMED_CHOICE,
  confirmationInputOf,
  dateTimePartsOf,
  isoOfLocalParts,
  nowDateTimeParts,
  type ConfirmChoice,
  type ConfirmMethod,
} from './customer-confirm.js';
import { PageField, SelectField } from './fields.js';

/**
 * R-134：客户确认表单对话框。确认订单时与详情里的登记 / 修改共用一套字段：
 * 方式（固定字符串码，界面只显示词条）、时间（默认现在，可改）、说明（选填）、
 * 凭据（选填，上传时带 customer_confirmation 类别）。确认订单时多一个
 * 「还没确认，先提交」选项，并写明提交后的后果与撤回方式。
 */
export interface CustomerConfirmDialogProps {
  readonly open: boolean;
  readonly mode: 'submit' | 'register' | 'edit';
  readonly orderNo: string;
  readonly initial?: {
    readonly method?: ConfirmMethod | '';
    readonly confirmedAt?: string | null;
    readonly note?: string | null;
    readonly files?: readonly DocFile[];
  };
  readonly busy?: boolean;
  readonly error?: ReactNode;
  readonly onCancel: () => void;
  /** 选「还没确认，先提交」时回传 undefined；其余回传完整登记内容。 */
  readonly onSubmit: (confirmation: CustomerConfirmationInput | undefined) => void | Promise<void>;
}

const isMethod = (value: string): value is ConfirmMethod =>
  (CONFIRM_METHODS as readonly string[]).includes(value);

export function CustomerConfirmDialog({
  open,
  mode,
  orderNo,
  initial,
  busy = false,
  error,
  onCancel,
  onSubmit,
}: CustomerConfirmDialogProps): ReactElement {
  const { t } = useTranslation();
  const baseId = useId();
  const initialParts = initial?.confirmedAt
    ? dateTimePartsOf(initial.confirmedAt)
    : nowDateTimeParts();
  const [choice, setChoice] = useState<ConfirmChoice | ''>(initial?.method ?? '');
  const [date, setDate] = useState(initialParts.date);
  const [time, setTime] = useState(initialParts.time);
  const [note, setNote] = useState(initial?.note ?? '');
  const [fileIds, setFileIds] = useState<readonly string[]>(
    (initial?.files ?? []).map((file) => file.id),
  );
  const [errors, setErrors] = useState<{ method?: string; time?: string }>({});
  const keys = 'salesOrders.customerConfirm';
  const submit = mode === 'submit';
  const title = submit
    ? t(`${keys}.submitTitle`, { name: orderNo })
    : t(`${keys}.${mode === 'edit' ? 'editTitle' : 'registerTitle'}`);
  const methodOptions = [
    ...(submit && initial?.method === undefined
      ? [{ value: NOT_CONFIRMED_CHOICE, label: t(`${keys}.notConfirmed`) }]
      : []),
    ...CONFIRM_METHODS.map((method) => ({
      value: method,
      label: t(`${keys}.methods.${method}`),
    })),
  ];
  const showRegistration = choice !== NOT_CONFIRMED_CHOICE;

  const handleSubmit = (): void => {
    const next: { method?: string; time?: string } = {};
    if (choice === '') next.method = t(`${keys}.methodRequired`);
    if (choice !== '' && showRegistration && isoOfLocalParts(date, time) === undefined) {
      next.time = t(`${keys}.timeInvalid`);
    }
    setErrors(next);
    if (next.method !== undefined || next.time !== undefined) return;
    if (choice === NOT_CONFIRMED_CHOICE) {
      void onSubmit(undefined);
      return;
    }
    if (!isMethod(choice)) return;
    const confirmation = confirmationInputOf(choice, date, time, note, fileIds);
    if (confirmation === undefined) return;
    void onSubmit(confirmation);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onCancel();
      }}
    >
      <DialogContent
        data-testid='customer-confirm-dialog'
        className='flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-2xl'
      >
        <DialogHeader className='shrink-0'>
          <DialogTitle>{title}</DialogTitle>
          {submit ? (
            <DialogDescription>{t(`${keys}.submitDescription`)}</DialogDescription>
          ) : null}
        </DialogHeader>
        <div className='-mx-6 min-h-0 flex-1 overflow-y-auto px-6'>
          <div className='flex flex-col gap-4'>
            <SelectField
              id={`${baseId}-method`}
              label={t(`${keys}.method`)}
              required
              error={errors.method}
              value={choice}
              onChange={(value) => {
                setChoice(value as ConfirmChoice | '');
                setErrors((old) => ({ ...old, method: undefined }));
              }}
              options={methodOptions}
              placeholder={t(`${keys}.methodPlaceholder`)}
              disabled={busy}
            />
            {choice === NOT_CONFIRMED_CHOICE ? (
              <p className='text-sm text-muted-foreground'>
                {t(`${keys}.notConfirmedHint`)}
              </p>
            ) : null}
            {showRegistration ? (
              <>
                <PageField
                  id={`${baseId}-date`}
                  label={t(`${keys}.time`)}
                  required
                  error={errors.time}
                >
                  <div className='flex min-w-0 gap-2'>
                    <DateField
                      id={`${baseId}-date`}
                      ariaLabel={t(`${keys}.date`)}
                      value={date}
                      onChange={(value) => {
                        setDate(value);
                        setErrors((old) => ({ ...old, time: undefined }));
                      }}
                      disabled={busy}
                      invalid={errors.time !== undefined}
                      className='min-w-0 flex-1'
                      testId='customer-confirm-date'
                    />
                    <TimeField
                      id={`${baseId}-time`}
                      ariaLabel={t(`${keys}.clock`)}
                      value={time}
                      onChange={(value) => {
                        setTime(value);
                        setErrors((old) => ({ ...old, time: undefined }));
                      }}
                      disabled={busy}
                      invalid={errors.time !== undefined}
                      className='w-28'
                      testId='customer-confirm-time'
                    />
                  </div>
                </PageField>
                <PageField id={`${baseId}-note`} label={t(`${keys}.note`)}>
                  <Textarea
                    id={`${baseId}-note`}
                    className='min-h-20'
                    maxLength={1000}
                    value={note}
                    disabled={busy}
                    placeholder={t(`${keys}.notePlaceholder`)}
                    onChange={(event) => setNote(event.currentTarget.value)}
                    data-testid='customer-confirm-note'
                  />
                </PageField>
                <div
                  role='group'
                  aria-labelledby={`${baseId}-files-label`}
                  className='flex flex-col gap-2'
                >
                  <span
                    id={`${baseId}-files-label`}
                    className='text-sm font-medium'
                  >
                    {t(`${keys}.credentials`)}
                  </span>
                  <DocFilesPanel
                    files={initial?.files ?? []}
                    ids={fileIds}
                    onChange={setFileIds}
                    disabled={busy}
                    uploadCategory='customer_confirmation'
                  />
                </div>
              </>
            ) : null}
            {error}
          </div>
        </div>
        <DialogFooter className='shrink-0'>
          <Button type='button' variant='outline' disabled={busy} onClick={onCancel}>
            {t(`${keys}.cancel`)}
          </Button>
          <PendingButton
            type='button'
            busy={busy}
            action='submit'
            data-testid='customer-confirm-submit'
            onClick={handleSubmit}
          >
            {submit ? t(`${keys}.submitConfirm`) : t(`${keys}.save`)}
          </PendingButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * R-134：清除客户确认必须带原因。形态照 void-reason-dialog.tsx（原因必填、空原因禁用确认），
 * 文案换成清除客户确认，不改共享的作废 / 撤回对话框。
 */
export function ClearCustomerConfirmDialog({
  open,
  summary,
  busy = false,
  error,
  onCancel,
  onConfirm,
}: {
  readonly open: boolean;
  readonly summary: string;
  readonly busy?: boolean;
  readonly error?: ReactNode;
  readonly onCancel: () => void;
  readonly onConfirm: (reason: string) => void | Promise<void>;
}): ReactElement {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const trimmed = reason.trim();
  const keys = 'salesOrders.customerConfirm';
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setReason('');
        if (!next && !busy) onCancel();
      }}
    >
      <DialogContent data-testid='customer-confirm-clear-dialog'>
        <DialogHeader>
          <DialogTitle>{t(`${keys}.clearTitle`, { name: summary })}</DialogTitle>
          <DialogDescription>{t(`${keys}.clearDescription`)}</DialogDescription>
        </DialogHeader>
        <div className='flex flex-col gap-3'>
          <Textarea
            aria-label={t(`${keys}.clearReasonLabel`)}
            placeholder={t(`${keys}.clearReasonPlaceholder`)}
            value={reason}
            maxLength={200}
            disabled={busy}
            data-testid='customer-confirm-clear-reason'
            onChange={(event) => setReason(event.target.value)}
          />
          {error}
        </div>
        <DialogFooter>
          <Button type='button' variant='outline' disabled={busy} onClick={onCancel}>
            {t(`${keys}.cancel`)}
          </Button>
          <PendingButton
            type='button'
            variant='destructive'
            busy={busy}
            action='submit'
            disabled={trimmed === ''}
            data-testid='customer-confirm-clear-submit'
            onClick={() => {
              if (trimmed !== '') void onConfirm(trimmed);
            }}
          >
            {t(`${keys}.clearConfirm`)}
          </PendingButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
