import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';

import {
  AttachmentPanel,
  type AttachmentFile,
} from '#components/attachment-list';
import { Alert, AlertDescription } from '#components/ui/alert';
import { PendingButton } from '#components/pending-button';
import { Button } from '#components/ui/button';
import { Field, FieldLabel } from '#components/ui/field';
import { Input } from '#components/ui/input';

import { dateTimeText } from '#lib/format';
import { FormSelect } from '#components/erp/form-select';
import { useValidationFocus } from '#components/erp/use-validation-focus';
import { Label } from '#components/ui/label';
import { RadioGroup, RadioGroupItem } from '#components/ui/radio-group';
import { Textarea } from '#components/ui/textarea';

import { feedbackAttachmentLabels } from './attachment-labels.js';
import {
  FEEDBACK_BIZ_DOC_TYPES,
  FeedbackClient,
  type FeedbackBizDocType,
  type FeedbackRow,
  type UploadedFeedbackFile,
} from './client.js';
import { feedbackErrorText } from './reasons.js';

const MAX_ATTACHMENTS = 10;
const MAX_BIZ_DOC_NO_LENGTH = 64;

/** S2b：没传上的文件留在面板上，带服务端原因码翻成的一句话与重试入口。 */
interface FailedUpload {
  readonly key: string;
  readonly file: File;
  readonly message: string;
}

/** 上传响应没有内容地址；详情读到的旧附件带 url，作为下载链接。 */
type FormAttachment = UploadedFeedbackFile & { readonly url?: string };

interface UploadingFile {
  readonly key: string;
  readonly name: string;
}

export interface FeedbackFormValues {
  readonly channel: 'web' | 'proxy';
  readonly customerName?: string | null;
  readonly senderName?: string | null;
  readonly senderContact?: string | null;
  readonly productName?: string | null;
  readonly model?: string | null;
  readonly batchNo?: string | null;
  readonly bizDocType?: FeedbackBizDocType | null;
  readonly bizDocNo?: string | null;
  readonly content: string;
  readonly note?: string | null;
  readonly attachmentIds: readonly string[];
}

interface Props {
  readonly mode: 'create' | 'edit';
  readonly client: FeedbackClient;
  readonly feedback?: FeedbackRow;
  readonly saving: boolean;
  readonly onSave: (values: FeedbackFormValues) => Promise<void> | void;
  readonly onCancel: () => void;
}

/**
 * 业务反馈单的表单。名字刻意不叫 `FeedbackForm` —— 那是框架的表单出错提示组件。
 * 原文只在新建时可填：落库后不可改，更正走备注。
 *
 * 附件：S4 的上传端点已并入主线；类型和大小只做前端提示，判定在服务端。
 */
export function FeedbackSheetForm({
  mode,
  client,
  feedback,
  saving,
  onSave,
  onCancel,
}: Props): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const [channel, setChannel] = useState<'web' | 'proxy'>(
    feedback?.customerName ? 'proxy' : 'web',
  );
  const [customerName, setCustomerName] = useState(feedback?.customerName ?? '');
  const [senderName, setSenderName] = useState('');
  const [senderContact, setSenderContact] = useState('');
  const [productName, setProductName] = useState(feedback?.productName ?? '');
  const [model, setModel] = useState(feedback?.model ?? '');
  const [batchNo, setBatchNo] = useState(feedback?.batchNo ?? '');
  const [bizDocType, setBizDocType] = useState(feedback?.bizDocType ?? '');
  const [bizDocNo, setBizDocNo] = useState(feedback?.bizDocNo ?? '');
  const [content, setContent] = useState(feedback?.content ?? '');
  const [note, setNote] = useState(feedback?.note ?? '');
  const [files, setFiles] = useState<readonly FormAttachment[]>(
    feedback?.attachments.map(
      ({ id, filename, mimeType, size, purgedAt, url }) => ({
        id,
        filename,
        mimeType,
        size,
        purgedAt: purgedAt ?? null,
        url,
      }),
    ) ?? [],
  );
  const [uploading, setUploading] = useState<readonly UploadingFile[]>([]);
  const [failed, setFailed] = useState<readonly FailedUpload[]>([]);
  const [validationError, setValidationError] = useState<string>();
  const [validationField, setValidationField] = useState<string>();
  const { focusKey } = useValidationFocus('feedback');
  // 聚焦到出错控件之后，把底部的校验提示也滚进视口（手机上提示区在首屏外）。
  useEffect(() => {
    if (!validationError || !validationField) return;
    document
      .getElementById(`feedback-${validationField}-error`)
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [validationError, validationField]);
  const [serverError, setServerError] = useState<string>();
  const formRef = useRef<HTMLFormElement>(null);
  const failureKeyRef = useRef(0);
  const uploadKeyRef = useRef(0);

  const submitLabel =
    mode === 'create' ? t('feedbacks.form.submit') : t('feedbacks.form.save');
  const proxy = channel === 'proxy';
  const busy = saving || uploading.length > 0;
  const labels = useMemo(() => feedbackAttachmentLabels(t), [t]);

  /** 每个文件独立成败：一个失败不吞掉同批里其它上传，面板能逐个重试。 */
  const sendOne = useCallback(
    async (file: File, key: string): Promise<void> => {
      try {
        const uploaded = await client.upload(file);
        setFiles((previous) => [...previous, uploaded]);
      } catch (error) {
        failureKeyRef.current += 1;
        // key 必须在 updater 之外定：同一批失败时 updater 会延后执行，
        // 在里面读 ref 会让多条拿到同一个值，移除一条就把别的也带走。
        const failureKey = `failed-${failureKeyRef.current}`;
        const message = feedbackErrorText(error, t);
        setFailed((previous) => [
          ...previous,
          { key: failureKey, file, message },
        ]);
      } finally {
        setUploading((previous) =>
          previous.filter((item) => item.key !== key),
        );
      }
    },
    [client, t],
  );

  const retry = (item: FailedUpload): void => {
    setFailed((previous) => previous.filter((entry) => entry.key !== item.key));
    uploadKeyRef.current += 1;
    const key = `upload-${uploadKeyRef.current}`;
    setUploading((previous) => [...previous, { key, name: item.file.name }]);
    void sendOne(item.file, key);
  };

  const upload = useCallback(
    (picked: readonly File[]): void => {
      if (picked.length === 0 || files.length >= MAX_ATTACHMENTS) return;
      setServerError(undefined);
      // 先截再传：多出来的文件不上传，免得留下没人引用的孤儿文件。
      const accepted = picked.slice(0, MAX_ATTACHMENTS - files.length);
      accepted.forEach((file) => {
        uploadKeyRef.current += 1;
        const key = `upload-${uploadKeyRef.current}`;
        setUploading((previous) => [...previous, { key, name: file.name }]);
        void sendOne(file, key);
      });
    },
    [files.length, sendOne],
  );

  /** AttachmentList 只能画自己的一套芯片；已清除的旧附件不能给会 410 的链接。 */
  const purged = files.flatMap((file) =>
    file.purgedAt
      ? [
          {
            file,
            date: dateTimeText(file.purgedAt, locale),
          },
        ]
      : [],
  );
  const shown: readonly AttachmentFile[] = files
    .filter((file) => !file.purgedAt)
    .map((file) => ({
      id: file.id,
      name: file.filename,
      size: file.size,
      url: file.url ?? '',
      downloadUrl: file.url ?? '',
      image: false,
      canRemove: true,
    }));

  const submit = async (): Promise<void> => {
    if (busy) return;
    setValidationError(undefined);
    setValidationField(undefined);
    setServerError(undefined);
    const fail = (field: string, message: string): void => {
      setValidationField(field);
      setValidationError(message);
      focusKey(field);
    };
    if (proxy && !customerName.trim()) {
      fail('customerName', t('feedbacks.errors.customerRequired'));
      return;
    }
    if (mode === 'create' && !content.trim()) {
      fail('content', t('feedbacks.form.contentRequired'));
      return;
    }
    if (bizDocNo.trim().length > MAX_BIZ_DOC_NO_LENGTH) {
      fail('bizDocNo', t('feedbacks.form.bizDocNoTooLong'));
      return;
    }
    // 服务端「不带键是不动、传 null 是清掉」：编辑态把清空的文本字段显式发 null，
    // 新建态继续省略空字段。
    const textValue = (value: string): string | null | undefined => {
      const trimmed = value.trim();
      if (trimmed) return trimmed;
      return mode === 'edit' ? null : undefined;
    };
    const selectValue = (value: string): FeedbackBizDocType | null | undefined => {
      if (value) return value as FeedbackBizDocType;
      return mode === 'edit' ? null : undefined;
    };
    const values: FeedbackFormValues = {
      channel,
      ...(proxy || mode === 'edit'
        ? {
            customerName: textValue(customerName),
            senderName: senderName.trim() || undefined,
            senderContact: senderContact.trim() || undefined,
          }
        : {}),
      productName: textValue(productName),
      model: textValue(model),
      batchNo: textValue(batchNo),
      bizDocType: selectValue(bizDocType),
      bizDocNo: textValue(bizDocNo),
      content: mode === 'create' ? content.trim() : content,
      note: textValue(note),
      attachmentIds: files.map((file) => file.id),
    };
    // 告诉外层 overlay 保存正在进行：保存成功后由 onSave 关窗，这时候不能再问「丢弃修改？」。
    // 未保存就离开仍然会问 —— 那个问题由 RouteOverlay 自己管。
    const form = formRef.current;
    const announce = (phase: 'start' | 'end'): void => {
      if (!form?.isConnected) return;
      form.dispatchEvent(
        new CustomEvent('nocobase:form-submit', {
          bubbles: true,
          detail: { phase },
        }),
      );
    };
    announce('start');
    try {
      await onSave(values);
    } catch (error) {
      setServerError(feedbackErrorText(error, t));
    } finally {
      announce('end');
    }
  };

  const clearFieldError = useCallback(
    (field: string): void => {
      if (validationField !== field) return;
      setValidationField(undefined);
      setValidationError(undefined);
    },
    [validationField],
  );

  const fields = useMemo(() => {
    const text = (
      key: string,
      value: string,
      change: (next: string) => void,
    ) => {
      const invalid = validationField === key;
      return (
        <div className='flex flex-col gap-1' key={key}>
          <Label htmlFor={`feedback-${key}`}>{t(`feedbacks.form.${key}`)}</Label>
          <Input
            id={`feedback-${key}`}
            value={value}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? `feedback-${key}-error` : undefined}
            onChange={(event) => {
              clearFieldError(key);
              change(event.target.value);
            }}
          />
        </div>
      );
    };
    const typeOptions = [
      { value: '', label: t('feedbacks.form.bizDocTypeNone') },
      ...FEEDBACK_BIZ_DOC_TYPES.map((value) => ({
        value,
        label: t(`feedbacks.bizDocTypes.${value}`),
      })),
    ];
    return (
      <div data-testid='feedback-form-fields' className='grid gap-3 sm:grid-cols-2'>
        {proxy
          ? [
              text('customerName', customerName, setCustomerName),
              text('senderName', senderName, setSenderName),
              text('senderContact', senderContact, setSenderContact),
            ]
          : null}
        {text('productName', productName, setProductName)}
        {text('model', model, setModel)}
        {text('batchNo', batchNo, setBatchNo)}
        <Field key='bizDocType'>
          <FieldLabel htmlFor='feedback-bizDocType'>
            {t('feedbacks.form.bizDocType')}
          </FieldLabel>
          <FormSelect
            id='feedback-bizDocType'
            invalid={false}
            value={bizDocType}
            options={typeOptions}
            onChange={setBizDocType}
            ariaLabel={t('feedbacks.form.bizDocType')}
          />
        </Field>
        <Field key='bizDocNo'>
          <FieldLabel htmlFor='feedback-bizDocNo'>
            {t('feedbacks.form.bizDocNo')}
          </FieldLabel>
          <Input
            id='feedback-bizDocNo'
            maxLength={MAX_BIZ_DOC_NO_LENGTH}
            value={bizDocNo}
            aria-invalid={validationField === 'bizDocNo' || undefined}
            aria-describedby={validationField === 'bizDocNo' ? 'feedback-bizDocNo-error' : undefined}
            onChange={(event) => {
              clearFieldError('bizDocNo');
              setBizDocNo(event.target.value);
            }}
          />
        </Field>
      </div>
    );
  }, [
    proxy,
    customerName,
    senderName,
    senderContact,
    productName,
    model,
    batchNo,
    bizDocType,
    bizDocNo,
    validationField,
    clearFieldError,
    t,
  ]);

  return (
    <form
      ref={formRef}
      className='flex flex-col gap-4'
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {mode === 'create' ? (
        <fieldset className='flex flex-wrap gap-4'>
          <legend className='text-sm font-medium'>
            {t('feedbacks.form.source')}
          </legend>
          <RadioGroup
            className='flex flex-row gap-4'
            value={channel}
            onValueChange={(value) => {
              setChannel(value as 'web' | 'proxy');
              setValidationField(undefined);
              setValidationError(undefined);
            }}
          >
            <label className='flex items-center gap-2 text-sm'>
              <RadioGroupItem
                value='web'
                aria-label={t('feedbacks.form.sourceSelf')}
              />
              {t('feedbacks.form.sourceSelf')}
            </label>
            <label className='flex items-center gap-2 text-sm'>
              <RadioGroupItem
                value='proxy'
                aria-label={t('feedbacks.form.sourceProxy')}
              />
              {t('feedbacks.form.sourceProxy')}
            </label>
          </RadioGroup>
        </fieldset>
      ) : null}

      {fields}

      <div className='flex flex-col gap-1'>
        <Label htmlFor='feedback-content'>{t('feedbacks.form.content')}</Label>
        {mode === 'edit' ? (
          <>
            <p
              data-testid='feedback-original'
              className='whitespace-pre-wrap rounded-md border bg-muted/40 p-3 text-sm leading-6'
            >
              {content}
            </p>
            <p className='text-xs text-muted-foreground'>
              {t('feedbacks.form.contentReadonly')}
            </p>
          </>
        ) : (
          <Textarea
            id='feedback-content'
            value={content}
            aria-invalid={validationField === 'content' || undefined}
            aria-describedby={validationField === 'content' ? 'feedback-content-error' : undefined}
            onChange={(event) => {
              clearFieldError('content');
              setContent(event.target.value);
            }}
            rows={5}
            className='resize-y'
          />
        )}
      </div>

      {mode === 'edit' ? (
        <div className='flex flex-col gap-1'>
          <Label htmlFor='feedback-note'>{t('feedbacks.form.note')}</Label>
          <Textarea
            id='feedback-note'
            value={note}
            onChange={(event) => setNote(event.target.value)}
            rows={3}
            className='resize-y'
          />
        </div>
      ) : null}

      <div className='flex flex-col gap-2'>
        <Label htmlFor='attachment-file-input'>
          {t('feedbacks.form.attachments')}
        </Label>
        {/* 定高的附件窗口：0 个附件也占位，多了在内部滚动，不把提交按钮顶走（R-026）。 */}
        <div
          data-testid='feedback-attachment-list'
          className='flex h-20 flex-col gap-1 overflow-y-auto'
        >
          <AttachmentPanel
            files={shown}
            labels={labels}
            locale={locale}
            uploading={uploading.map((item) => item.name)}
            hint={t('feedbacks.form.attachmentHint')}
            onUpload={upload}
            onRemove={async (file) => {
              setFiles((previous) =>
                previous.filter((item) => item.id !== file.id),
              );
            }}
          />
          {/* 已清除的旧附件不给会 410 的链接，AttachmentList 没有逐条自定义插槽，单独留一行说明。 */}
          {purged.map(({ file, date }) => (
            <div key={file.id} className='flex items-center gap-2 text-sm'>
              <span className='min-w-0 truncate'>{file.filename}</span>
              <span className='text-xs text-muted-foreground'>
                {t('feedbacks.attachmentPurged', { date })}
              </span>
              <Button
                type='button'
                variant='ghost'
                size='sm'
                aria-label={`${t('feedbacks.form.removeAttachment')} ${file.filename}`}
                onClick={() =>
                  setFiles((previous) =>
                    previous.filter((item) => item.id !== file.id),
                  )
                }
              >
                <X className='size-4' />
              </Button>
            </div>
          ))}
        </div>
        {/* S2b：失败项单独一列，不混进已上传清单；文字说明原因，逐个可重试。 */}
        {failed.length > 0 ? (
          <ul data-testid='feedback-upload-failures' className='flex flex-col gap-1'>
            {failed.map((item) => (
              <li
                key={item.key}
                role='alert'
                className='flex items-center gap-2 text-sm'
              >
                <span className='truncate'>{item.file.name}</span>
                <span className='text-xs text-muted-foreground'>
                  {t('feedbacks.form.uploadFailed')}: {item.message}
                </span>
                <Button
                  type='button'
                  variant='outline'
                  size='sm'
                  onClick={() => retry(item)}
                >
                  {t('feedbacks.form.retryUpload')}
                </Button>
                <Button
                  type='button'
                  variant='ghost'
                  size='sm'
                  aria-label={`${t('feedbacks.form.removeFailedUpload')} ${item.file.name}`}
                  onClick={() =>
                    setFailed((previous) =>
                      previous.filter((entry) => entry.key !== item.key),
                    )
                  }
                >
                  <X className='size-4' />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      {/* 定高的提示区：空态也占位，出错提示出现/消失不改变上方字段与下方按钮的坐标（R-026）。 */}
      <div
        data-testid='feedback-form-messages'
        className='flex h-16 flex-col gap-2 overflow-y-auto'
      >
        {validationError ? (
          <Alert variant='destructive' role='alert'>
            <AlertDescription>
              <span id={validationField ? `feedback-${validationField}-error` : undefined}>
                {validationError}
              </span>
            </AlertDescription>
          </Alert>
        ) : null}
        {serverError ? (
          <Alert variant='destructive' role='alert'>
            <AlertDescription>{serverError}</AlertDescription>
          </Alert>
        ) : null}
      </div>

      {/* 操作行钉在滚动体底部：编辑态附件再多也不会把提交按钮挤出可视区（R-026）。 */}
      <div
        data-testid='feedback-form-actions'
        className='sticky bottom-0 z-10 flex items-center gap-2 bg-popover'
      >
        <PendingButton type='submit' busy={busy}>
          {submitLabel}
        </PendingButton>
        <Button type='button' variant='outline' onClick={onCancel}>
          {t('actions.cancel')}
        </Button>
      </div>
    </form>
  );
}

export default FeedbackSheetForm;
