import { useApiClient, useToaster } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useEffect, useState, type ReactElement } from 'react';

import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { Button } from '#components/ui/button';
import { Card } from '#components/ui/card';

/**
 * RS-SET-027：三张内置打印模板的列表，只列元信息并可按单据类型设默认。
 * 没有设计器入口（旧系统设计器字段没拍到，R-072 第三批选甲）；
 * 三联二等分的版式仍由打印视图按单据写死，这里只改默认映射。
 */
interface DocPrintTemplate {
  code: string;
  name: string;
  docType: string;
  maxLines: number;
}
type DefaultTemplates = Readonly<Record<string, string>>;

interface TemplateList {
  items: readonly DocPrintTemplate[];
  defaults: DefaultTemplates;
}

export default function DocPrintTemplatesPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const [list, setList] = useState<TemplateList | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void api
      .request<TemplateList>({ path: 'doc-print/templates', signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setList(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          toaster.show({ type: 'error', title: t('docPrintTemplates.loadFailed') });
        }
      });
    return () => controller.abort();
  }, [api, t, toaster]);

  const setDefault = async (template: DocPrintTemplate): Promise<void> => {
    setSaving(template.code);
    try {
      await api.request<{ defaultTemplates: DefaultTemplates }>({
        path: 'doc-print/templates/default',
        method: 'PATCH',
        json: { docType: template.docType, templateCode: template.code },
      });
      const current = await api.request<TemplateList>({ path: 'doc-print/templates' });
      setList(current);
      toaster.show({ type: 'success', title: t('docPrintTemplates.saved') });
    } catch {
      toaster.show({ type: 'error', title: t('docPrintTemplates.saveFailed') });
    } finally {
      setSaving(null);
    }
  };

  return (
    <PageContainer>
      <PageHeader
        title={t('docPrintTemplates.title')}
        description={t('docPrintTemplates.description')}
      />
      <Card className='flex flex-col gap-4 p-6'>
        {list?.items.map((template) => {
          const isDefault = list.defaults[template.docType] === template.code;
          return (
            <div
              key={template.code}
              className='flex items-center justify-between gap-4 border-b py-3 last:border-b-0'
            >
              <div className='flex flex-col gap-1 text-sm'>
                <span className='font-medium'>{t(template.name)}</span>
                <span className='text-muted-foreground'>
                  {t(`docPrintTemplates.docType.${template.docType}`)}
                  {' · '}
                  {t('docPrintTemplates.maxLines', { count: template.maxLines })}
                </span>
              </div>
              <div className='flex items-center gap-3'>
                {isDefault ? <span>{t('docPrintTemplates.default')}</span> : null}
                <Button
                  variant='outline'
                  disabled={isDefault || saving !== null}
                  aria-label={`${t('docPrintTemplates.setDefault')} ${t(template.name)}`}
                  onClick={() => void setDefault(template)}
                >
                  {t('docPrintTemplates.setDefault')}
                </Button>
              </div>
            </div>
          );
        })}
        <p className='text-sm text-muted-foreground'>{t('docPrintTemplates.noDesigner')}</p>
      </Card>
    </PageContainer>
  );
}
