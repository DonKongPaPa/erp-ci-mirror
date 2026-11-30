import { useApiClient, useSubmission, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { Upload } from 'lucide-react';
import { useMemo, useState, type ReactElement } from 'react';
import { useParams, useSearchParams } from 'react-router';

import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from '#components/ui/combobox';
import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';
import { Label } from '#components/ui/label';
import { PendingButton } from '#components/pending-button';
import { RouteDialog } from '#components/route-dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';
import { Textarea } from '#components/ui/textarea';
import { useRouteOverlay } from '#components/use-route-overlay';
import { errorText } from '#components/erp/messages';
import {
  personChoices,
  usePersonOptions,
} from '#components/erp/options';
import {
  PROCESS_DOC_CATEGORIES,
  PROCESS_DOC_CATEGORY_LABELS,
  PROCESS_DOC_RESOURCE,
  ProcessDocumentsClient,
  type PersonRef,
  type ProcessDocCategory,
} from '#lib/process-documents';

/**
 * 上传工艺文件的路由对话框：先上传得到未绑定的 fileId，再追加版本行，最后写变更记录。
 * 三次写各带派生自同一次投递的幂等键；中途失败不关框，用户能改完再提交。
 *
 * 收件人下拉只列 person-options 回的标识与姓名；服务端的角色指派解析是收件人的真正来源，
 * 这里选中的人随变更请求一起发出，服务端按设计忽略客户端收件人、只记通知时刻的快照。
 */
function UploadForm({ docKey }: { readonly docKey: string }): ReactElement {
  const { t } = useTranslation();
  const { itemId = '' } = useParams();
  const { close } = useRouteOverlay();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new ProcessDocumentsClient(api), [api]);
  const maintain = useCan({ resource: PROCESS_DOC_RESOURCE, action: 'maintain' });
  const people = usePersonOptions(!maintain.isPending && maintain.can);
  const submission = useSubmission({
    scope: `${itemId}:process-doc:upload:${docKey || 'new'}`,
  });
  const [file, setFile] = useState<File>();
  const [category, setCategory] = useState<ProcessDocCategory>('drawing');
  const [reason, setReason] = useState('');
  const [selected, setSelected] = useState<readonly string[]>([]);
  const [error, setError] = useState<string>();

  const choices = personChoices(people.items);
  const recipients: readonly PersonRef[] = selected.flatMap((userId) => {
    const option = choices.find((choice) => choice.value === userId);
    return option ? [{ userId, name: option.label }] : [];
  });

  const submit = async (): Promise<void> => {
    if (file === undefined) {
      setError(t('processDocs.upload.fileRequired'));
      return;
    }
    if (reason.trim() === '') {
      setError(t('processDocs.upload.reasonRequired'));
      return;
    }
    setError(undefined);
    try {
      await submission.run(
        { file, category, reason, recipients },
        async (key, _signal, snapshot) => {
          const body = new FormData();
          body.append('file', snapshot.file);
          const uploaded = await api.request<{ id: string; name: string }>({
            path: 'doc-files',
            method: 'POST',
            body,
          });
          const created = await client.create(
            {
              itemId,
              category: snapshot.category,
              name: uploaded.name,
              fileId: uploaded.id,
              ...(docKey === '' ? {} : { docKey }),
            },
            `${key}:version`,
          );
          await client.appendChange(
            created.id,
            { reason: snapshot.reason, recipients: snapshot.recipients },
            `${key}:change`,
          );
          return created;
        },
      );
      toaster.show({ type: 'success', title: t('processDocs.upload.success') });
      void close();
    } catch (cause) {
      setError(errorText(cause, t));
    }
  };

  return (
    <>
      {maintain.isPending ? (
        <p role='status' className='text-sm text-muted-foreground'>
          {t('processDocs.loading')}
        </p>
      ) : !maintain.can ? (
        <p role='alert' className='text-sm text-muted-foreground'>
          {t('processDocs.upload.noAccess')}
        </p>
      ) : (
        <div className='flex flex-col gap-4'>
          <div className='flex flex-col gap-1.5'>
            <Label htmlFor='process-doc-file'>{t('processDocs.upload.file')}</Label>
            <Input
              id='process-doc-file'
              type='file'
              accept='.jpg,.jpeg,.png,.webp,.pdf'
              onChange={(event) => setFile(event.target.files?.[0])}
            />
          </div>
          <div className='flex flex-col gap-1.5'>
            <Label htmlFor='process-doc-category'>
              {t('processDocs.upload.category')}
            </Label>
            <Select
              items={PROCESS_DOC_CATEGORIES.map((value) => ({
                value,
                label: t(PROCESS_DOC_CATEGORY_LABELS[value]),
              }))}
              value={category}
              onValueChange={(next) =>
                setCategory(next as ProcessDocCategory)
              }
            >
              <SelectTrigger id='process-doc-category' className='w-full'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent className='w-auto max-w-[min(var(--container-sm),var(--available-width))] min-w-(--anchor-width) [&_[data-slot=select-item]>:first-child]:whitespace-normal'>
                {PROCESS_DOC_CATEGORIES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {t(PROCESS_DOC_CATEGORY_LABELS[value])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className='flex flex-col gap-1.5'>
            <Label htmlFor='process-doc-reason'>
              {t('processDocs.upload.reason')}
            </Label>
            <Textarea
              id='process-doc-reason'
              value={reason}
              rows={3}
              className='resize-y'
              onChange={(event) => setReason(event.target.value)}
            />
          </div>
          <div className='flex flex-col gap-1.5'>
            <Label htmlFor='process-doc-recipients'>
              {t('processDocs.upload.recipients')}
            </Label>
            <p className='text-xs text-muted-foreground'>
              {t('processDocs.upload.recipientsHint')}
            </p>
            <Combobox
              items={choices.map((choice) => choice.value)}
              itemToStringLabel={(value) =>
                choices.find((choice) => choice.value === value)?.label ?? value
              }
              multiple
              value={selected}
              onValueChange={(next) =>
                setSelected(
                  Array.isArray(next) ? next : typeof next === 'string' ? [next] : [],
                )
              }
            >
              <ComboboxTrigger
                id='process-doc-recipients'
                render={<Button variant='outline' className='w-full justify-between font-normal' />}
              >
                <span className='min-w-0 truncate'>
                  {selected.length === 0
                    ? t('processDocs.upload.recipientsPlaceholder')
                    : recipients.map((person) => person.name).join(', ')}
                </span>
              </ComboboxTrigger>
              <ComboboxContent>
                <ComboboxInput
                  aria-label={t('processDocs.upload.recipients')}
                  placeholder={t('processDocs.upload.recipientsSearch')}
                  showTrigger={false}
                />
                <ComboboxEmpty>{t('processDocs.upload.recipientsEmpty')}</ComboboxEmpty>
                <ComboboxList>
                  {(value: string) => (
                    <ComboboxItem key={value} value={value}>
                      {choices.find((choice) => choice.value === value)?.label ?? value}
                    </ComboboxItem>
                  )}
                </ComboboxList>
              </ComboboxContent>
            </Combobox>
          </div>
          {error === undefined ? null : (
            <p role='alert' className='text-sm text-destructive'>
              {error}
            </p>
          )}
          <div className='flex justify-end gap-2'>
            <Button variant='outline' onClick={() => void close()}>
              {t('settings.cancel')}
            </Button>
            <PendingButton
              busy={submission.submitting}
              onClick={() => void submit()}
              action='create'
            >
              <Upload data-icon='inline-start' aria-hidden='true' />
              {t('processDocs.upload.submit')}
            </PendingButton>
          </div>
        </div>
      )}
    </>
  );
}

/** 对话框外壳与表单分层：useRouteOverlay 必须在 RouteDialog 提供的上下文里调用。 */
export default function ProcessDocumentUploadPage(): ReactElement {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const docKey = params.get('docKey') ?? '';
  return (
    <RouteDialog
      title={t(
        docKey === ''
          ? 'processDocs.upload.newTitle'
          : 'processDocs.upload.versionTitle',
      )}
    >
      <UploadForm docKey={docKey} />
    </RouteDialog>
  );
}
