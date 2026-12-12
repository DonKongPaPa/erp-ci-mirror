import type { AttachmentLabels } from '#components/attachment-list';

type Translate = (key: string, options?: Record<string, unknown>) => string;

/**
 * 反馈单附件区给 AttachmentPanel 的词条。`{{name}}` 是 i18n 的占位写法，
 * 组件自己用 `{name}` 填，所以这里先去掉一层花括号。
 * 删除按钮的可访问名沿用原来的「Remove attachment <文件名>」。
 */
export function feedbackAttachmentLabels(t: Translate): AttachmentLabels {
  const text = (key: string): string =>
    t(key).replace(/\{\{(\w+)\}\}/gu, '{$1}');
  return {
    title: text('feedbacks.form.attachments'),
    images: text('feedbacks.form.attachmentImages'),
    files: text('feedbacks.form.attachmentFiles'),
    pending: text('feedbacks.form.attachmentPending'),
    upload: text('feedbacks.form.attachmentUpload'),
    preview: text('feedbacks.form.attachmentPreview'),
    download: text('feedbacks.form.attachmentDownload'),
    remove: `${text('feedbacks.form.removeAttachment')} {name}`,
    uploading: text('feedbacks.form.uploading'),
    removeTitle: text('feedbacks.form.attachmentRemoveTitle'),
    removeDescription: text('feedbacks.form.attachmentRemoveDescription'),
    removeConfirm: text('feedbacks.form.attachmentRemoveConfirm'),
    cancel: text('actions.cancel'),
    previous: text('feedbacks.form.attachmentPrevious'),
    next: text('feedbacks.form.attachmentNext'),
  };
}
