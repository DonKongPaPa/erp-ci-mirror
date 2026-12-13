import { useApiClient } from '@nocobase/app-client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { Loader2Icon, UploadIcon } from 'lucide-react';
import { useMemo, useRef, useState, type ReactElement } from 'react';

import {
  AttachmentList,
  type AttachmentFile,
} from '#components/attachment-list';
import { FormField, type FormApi } from '#components/erp/form-dialog';
import {
  acceptDocFiles,
  docFileImage,
  docFileLabels,
  DocFilesClient,
  type DocFile,
} from '#components/erp/doc-files';
import { errorText } from '#components/erp/messages';
import { Button } from '#components/ui/button';

import type { ItemFile } from './client.js';
import type { ItemFormValues } from './model.js';

/** 六张商品图各自一个图片位；表单里仍是 `image1`…`image6`，提交时按数组顺序拼成 `imageFileIds`。 */
const SLOTS = [
  { index: 1, key: 'image1' },
  { index: 2, key: 'image2' },
  { index: 3, key: 'image3' },
  { index: 4, key: 'image4' },
  { index: 5, key: 'image5' },
  { index: 6, key: 'image6' },
] as const;

/**
 * RS-SAL-005：订单明细只读的物品首图，与图片位共用 `GET /api/doc-files/:id/content`
 * 的内容通道（按 items.view 放行），不把文件 id 端给用户。
 *
 * 图片位上传只校验 DOC_FILE_TYPES（jpeg / png / webp / pdf），绑定也不看内容类型，
 * 明细行又只有 id：<img> 解不出来时按 `AttachmentList` 对非图片的既有处理降级成
 * 附件芯片，不把浏览器的裂图图标留在表格里。记住出错的 URL 而不是一个布尔值，
 * 换到另一个文件 id 时会重新尝试。
 */
export function ItemImageThumb({
  fileId,
  name,
}: {
  readonly fileId: string;
  /** 可访问名（缩略图的 alt / 降级后附件芯片的名字），由调用方按行号给。 */
  readonly name: string;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const client = useMemo(() => new DocFilesClient(api), [api]);
  const url = client.contentUrl(fileId);
  const [failedUrl, setFailedUrl] = useState<string>();
  if (failedUrl === url) {
    const files: readonly AttachmentFile[] = [
      { id: fileId, name, url, downloadUrl: url, image: false },
    ];
    return (
      <AttachmentList
        files={files}
        labels={docFileLabels(t)}
        locale={locale}
        className='min-w-24'
      />
    );
  }
  return (
    <img
      src={url}
      alt={name}
      loading='lazy'
      className='size-20 shrink-0 rounded-md border bg-muted object-cover sm:size-24'
      onError={() => setFailedUrl(url)}
    />
  );
}

/**
 * RS-ITM-011：物品的六个图片位。上传走与单据附件同一个 `POST /api/doc-files`，
 * 回来后把 id 写进对应的表单字段；页面只显示缩略图（图片）或文件名（其它）与删除按钮，
 * 不把文件 id 端给用户。
 */
export function ItemImageFields({
  form,
  images = [],
}: {
  readonly form: FormApi<ItemFormValues>;
  /** 编辑时详情读到的图片元数据；没读到时只显示通用名字。 */
  readonly images?: readonly ItemFile[];
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const client = useMemo(() => new DocFilesClient(api), [api]);
  const [uploaded, setUploaded] = useState<Readonly<Record<string, DocFile>>>({});
  const known = (id: string): DocFile | undefined =>
    images.find((file) => file.id === id) ?? uploaded[id];
  return (
    <>
      {SLOTS.map(({ index, key }) => (
        <FormField
          key={key}
          name={key}
          label={t('items.fields.imageSlot', { index })}
          hint={index === 1 ? t('items.fields.imageSlotHint') : undefined}
        >
          {(inputId) => (
            <ImageSlot
              inputId={inputId}
              index={index}
              value={form.values[key]}
              file={known(form.values[key])}
              client={client}
              onUploaded={(file) => {
                setUploaded((old) => ({ ...old, [file.id]: file }));
                form.set(key, file.id);
              }}
              onRemove={() => form.set(key, '')}
            />
          )}
        </FormField>
      ))}
    </>
  );
}

function ImageSlot({
  inputId,
  index,
  value,
  file,
  client,
  onUploaded,
  onRemove,
}: {
  readonly inputId: string;
  readonly index: number;
  readonly value: string;
  readonly file: DocFile | undefined;
  readonly client: DocFilesClient;
  readonly onUploaded: (file: DocFile) => void;
  readonly onRemove: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string>();
  const labels = docFileLabels(t);

  const upload = async (picked: readonly File[]): Promise<void> => {
    const accepted = acceptDocFiles(picked, 0);
    const chosen = accepted[0];
    if (chosen === undefined) {
      setError(t('erp.docFiles.invalid'));
      return;
    }
    setError(undefined);
    setUploading(true);
    try {
      onUploaded(await client.upload(chosen));
    } catch (cause) {
      setError(errorText(cause, t));
    } finally {
      setUploading(false);
    }
  };

  // 只有 id 没有元数据时（详情没读到），也用通用名字显示，不把 id 端给用户。
  const shownFile: DocFile | undefined =
    file ??
    (value
      ? { id: value, name: t('items.fields.uploadedFile'), contentType: '', size: 0 }
      : undefined);
  const shown: readonly AttachmentFile[] = shownFile
    ? [
        {
          id: shownFile.id,
          name: shownFile.name,
          size: shownFile.size,
          image: docFileImage(shownFile),
          url: client.contentUrl(shownFile.id),
          downloadUrl: client.contentUrl(shownFile.id),
          canRemove: true,
        },
      ]
    : [];

  return (
    <div className='flex min-w-0 flex-col gap-2'>
      {shownFile ? (
        <AttachmentList
          files={shown}
          labels={labels}
          locale={locale}
          onRemove={onRemove}
        />
      ) : (
        <div className='flex min-h-20 items-center justify-center rounded-lg border border-dashed bg-muted/20 p-2'>
          <Button
            type='button'
            variant='ghost'
            size='sm'
            disabled={uploading}
            aria-label={t('items.fields.uploadImageSlot', { index })}
            onClick={() => inputRef.current?.click()}
          >
            {uploading ? (
              <Loader2Icon data-icon='inline-start' className='animate-spin' />
            ) : (
              <UploadIcon data-icon='inline-start' />
            )}
            {t('items.fields.uploadImage')}
          </Button>
        </div>
      )}
      {/* ui-component-exception: 浏览器文件选择器必须用原生 input type=file，按钮只是它的触发口 */}
      <input
        ref={inputRef}
        id={inputId}
        type='file'
        accept='.jpg,.jpeg,.png,.webp,.pdf'
        hidden
        data-testid={`item-image-input-${index}`}
        onChange={(event) => {
          void upload([...(event.target.files ?? [])]);
          event.target.value = '';
        }}
      />
      {error ? (
        <p role='alert' className='text-sm text-destructive'>
          {error}
        </p>
      ) : null}
    </div>
  );
}
