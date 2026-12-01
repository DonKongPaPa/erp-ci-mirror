import { useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

/**
 * 公式预览：把公式文本原样显示出来，只读、不执行任何算术，也不改报价单。
 * 与端点的 `GET /quotation-formulas/:id/preview` 同一口径；表单里显示的是当前要保存的文本。
 */
export function FormulaPreview({
  text,
}: {
  readonly text: string;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <div className='flex flex-col gap-1.5'>
      <span className='text-sm font-medium'>{t('quotationFormulas.fields.preview')}</span>
      <pre
        data-testid='formula-preview'
        aria-label={t('quotationFormulas.fields.preview')}
        className='min-h-16 overflow-x-auto rounded-md border border-border bg-muted/40 p-3 text-sm text-foreground'
      >
        {text.trim() === '' ? t('quotationFormulas.emptyPreview') : text}
      </pre>
      <span className='text-xs text-muted-foreground'>
        {t('quotationFormulas.previewHint')}
      </span>
    </div>
  );
}
