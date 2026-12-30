import { useApiClient } from '@nocobase/app-client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { useMemo, useState, type ReactElement } from 'react';

import {
  AttachmentPanel,
  type AttachmentFile,
} from '#components/attachment-list';
import { errorText } from '#components/erp/messages';

import {
  acceptDocFiles,
  docFileCategoryLabel,
  docFileImage,
  docFileLabels,
  DocFilesClient,
  DOC_FILE_MAX_COUNT,
  type DocFile,
} from './doc-files.js';

/**
 * 各单据上的「单据附件」区：复用反馈单那一套展示组件，上传/下载接通用附件端点。
 * `ids` 是单据请求体里的 `fileIds`，父层保存时整组提交；这里只改这一组 id。
 */
export function DocFilesPanel({
  files,
  ids,
  onChange,
  disabled = false,
  uploadCategory,
}: {
  readonly files: readonly DocFile[];
  readonly ids: readonly string[];
  readonly onChange: (ids: readonly string[]) => void;
  readonly disabled?: boolean;
  /** R-134：新上传的附件带上这个类别（如 customer_confirmation）；不传为通用附件。 */
  readonly uploadCategory?: string;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const client = useMemo(() => new DocFilesClient(api), [api]);
  const [uploading, setUploading] = useState<readonly string[]>([]);
  const [error, setError] = useState<string>();
  // 刚上传的文件：父层的 `files` 是保存前读到的旧清单，新建单据时还是空数组。
  // 这里按 id 记住元数据，让上传成功的名字/缩略图立刻可见；从组里去掉的 id 不再显示。
  const [uploaded, setUploaded] = useState<readonly DocFile[]>([]);

  const labels = docFileLabels(t);

  const known = new Map<string, DocFile>([
    ...files.map((file) => [file.id, file] as const),
    // 父层已经读到的元数据优先；上传回来的只补缺。
    ...uploaded.map((file) => [file.id, file] as const),
  ]);
  const shown: readonly AttachmentFile[] = ids.map((id) => {
    // 服务端详情总会带元数据；万一只有 id，也只显示通用名字，不把 id 端给用户。
    const file = known.get(id) ?? {
      id,
      name: t('erp.docFiles.unknown'),
      contentType: '',
      size: 0,
    };
    const badge = docFileCategoryLabel(t, file.category);
    return {
      id: file.id,
      name: file.name,
      size: file.size,
      image: docFileImage(file),
      url: client.contentUrl(file.id),
      downloadUrl: client.contentUrl(file.id),
      // 有 onRemove 时才画删除按钮；disabled 的面板不给 onRemove。
      canRemove: !disabled,
      ...(badge === undefined ? {} : { badge }),
    };
  });

  const upload = async (picked: readonly File[]): Promise<void> => {
    if (disabled) return;
    const accepted = acceptDocFiles(picked, ids.length);
    if (accepted.length === 0) {
      setError(t('erp.docFiles.invalid'));
      return;
    }
    setError(undefined);
    setUploading(accepted.map((file) => file.name));
    try {
      const received = await Promise.all(
        accepted.map((file) => client.upload(file, uploadCategory)),
      );
      setUploaded((old) => [...old, ...received]);
      onChange([...ids, ...received.map((file) => file.id)]);
    } catch (cause) {
      setError(errorText(cause, t));
    } finally {
      setUploading([]);
    }
  };

  return (
    <div className='flex flex-col gap-2'>
      <AttachmentPanel
        files={shown}
        labels={labels}
        locale={locale}
        uploading={uploading}
        hint={t('erp.docFiles.hint', { count: DOC_FILE_MAX_COUNT })}
        {...(disabled
          ? {}
          : {
              onUpload: (picked) => void upload(picked),
              onRemove: async (file) => {
                setUploaded((old) => old.filter((one) => one.id !== file.id));
                onChange(ids.filter((id) => id !== file.id));
              },
            })}
      />
      {error ? (
        <p role='alert' className='text-sm text-destructive'>
          {error}
        </p>
      ) : null}
    </div>
  );
}
