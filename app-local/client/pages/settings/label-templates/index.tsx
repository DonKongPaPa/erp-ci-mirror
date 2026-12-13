import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, useState, type ReactElement } from 'react';
import { Link, Outlet } from 'react-router';

import { ConfirmDialog } from '#components/erp/confirm';
import { errorText } from '#components/erp/messages';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { Badge } from '#components/ui/badge';
import { Button } from '#components/ui/button';
import { Card } from '#components/ui/card';
import { useListData } from '#hooks/use-list-data';
import { announceDataChange } from '#hooks/use-data-changes';
import {
  labelFieldTitle,
  type LabelTemplate,
} from '#lib/label-templates';

import { LabelTemplatesClient } from './client.js';
import { BIZ_DICT_RESOURCE, LABEL_TEMPLATES_SCOPE } from './page-id.js';

/**
 * R019-07 标签模板维护页（系统设置 → 系统）。默认只有 root 能进；
 * 新建、编辑、删除、设默认再按业务字典的 manage 动作显隐。
 * 删除默认模板被服务端拒绝：界面不给默认行的删除按钮，错误也原样提示。
 */
export default function LabelTemplatesPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new LabelTemplatesClient(api), [api]);
  const manage = useCan({ resource: BIZ_DICT_RESOURCE, action: 'manage' });
  const list = useListData<{ items: readonly LabelTemplate[] }>('label-templates', {
    active: !manage.isPending,
    scopes: [LABEL_TEMPLATES_SCOPE],
  });
  const [busy, setBusy] = useState<string | undefined>();
  const [deleting, setDeleting] = useState<LabelTemplate | undefined>();
  const [deleteError, setDeleteError] = useState<string | undefined>();

  const setDefault = async (template: LabelTemplate): Promise<void> => {
    setBusy(template.id);
    try {
      await client.setDefault(template.id);
      announceDataChange({ scopes: [LABEL_TEMPLATES_SCOPE] });
      toaster.show({ type: 'success', title: t('labelTemplates.defaultSaved') });
    } catch (error) {
      toaster.show({ type: 'error', title: errorText(error, t) });
    } finally {
      setBusy(undefined);
    }
  };

  const remove = async (): Promise<void> => {
    if (deleting === undefined) return;
    setBusy(deleting.id);
    setDeleteError(undefined);
    try {
      await client.remove(deleting.id);
      setDeleting(undefined);
      announceDataChange({ scopes: [LABEL_TEMPLATES_SCOPE] });
      toaster.show({ type: 'success', title: t('labelTemplates.deleted') });
    } catch (error) {
      setDeleteError(errorText(error, t));
    } finally {
      setBusy(undefined);
    }
  };

  const newButton = manage.can ? (
    <Button
      nativeButton={false}
      render={<Link to='/settings/label-templates/new' />}
    >
      {t('labelTemplates.new')}
    </Button>
  ) : null;
  const items = list.data?.items;

  return (
    <PageContainer>
      <PageHeader
        title={t('labelTemplates.title')}
        description={t('labelTemplates.description')}
        actions={newButton}
      />
      <Card className='flex flex-col gap-4 p-6'>
        <p className='text-sm text-muted-foreground'>{t('labelTemplates.note')}</p>
        {list.error === undefined ? null : (
          <p role='alert' className='text-sm text-destructive'>
            {t('labelTemplates.loadFailed')}
          </p>
        )}
        {items === undefined ? (
          list.loading && list.error === undefined ? (
            <p className='text-sm text-muted-foreground'>{t('status.loading')}</p>
          ) : null
        ) : items.length === 0 ? (
          <div className='flex flex-col gap-2'>
            <p className='font-medium'>{t('labelTemplates.empty')}</p>
            <p className='text-sm text-muted-foreground'>{t('labelTemplates.emptyHint')}</p>
            {newButton}
          </div>
        ) : (
          <ul className='flex flex-col'>
            {items.map((template) => (
              <li
                key={template.id}
                className='flex flex-wrap items-center justify-between gap-3 border-b py-3 last:border-b-0'
              >
                <div className='flex min-w-0 flex-col gap-1 text-sm'>
                  <span className='flex items-center gap-2 font-medium'>
                    <span className='min-w-0 break-words'>{template.name}</span>
                    {template.isDefault ? (
                      <Badge variant='secondary'>{t('labelTemplates.default')}</Badge>
                    ) : null}
                  </span>
                  <span className='text-muted-foreground'>
                    {t('labelTemplates.sizeValue', {
                      width: template.widthMm,
                      height: template.heightMm,
                    })}
                    {' · '}
                    {t(`labelTemplates.fontSizeValue.${template.fontSize}`)}
                  </span>
                  <span className='text-muted-foreground'>
                    {template.fields.map((field) => labelFieldTitle(field, t)).join(' / ')}
                  </span>
                  {template.isDefault && manage.can ? (
                    <span className='text-xs text-muted-foreground'>
                      {t('labelTemplates.defaultCannotDelete')}
                    </span>
                  ) : null}
                </div>
                {manage.can ? (
                  <div className='flex flex-wrap items-center gap-2'>
                    {template.isDefault ? null : (
                      <Button
                        variant='outline'
                        disabled={busy !== undefined}
                        aria-label={`${t('labelTemplates.setDefault')} ${template.name}`}
                        onClick={() => void setDefault(template)}
                      >
                        {t('labelTemplates.setDefault')}
                      </Button>
                    )}
                    <Button
                      variant='outline'
                      nativeButton={false}
                      render={
                        <Link
                          to={`/settings/label-templates/${encodeURIComponent(template.id)}/edit`}
                          aria-label={`${t('labelTemplates.edit')} ${template.name}`}
                        />
                      }
                    >
                      {t('labelTemplates.edit')}
                    </Button>
                    {template.isDefault ? null : (
                      <Button
                        variant='destructive'
                        disabled={busy !== undefined}
                        aria-label={`${t('labelTemplates.delete')} ${template.name}`}
                        onClick={() => {
                          setDeleteError(undefined);
                          setDeleting(template);
                        }}
                      >
                        {t('labelTemplates.delete')}
                      </Button>
                    )}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <ConfirmDialog
        open={deleting !== undefined}
        title={t('labelTemplates.deleteTitle', { name: deleting?.name ?? '' })}
        description={t('labelTemplates.deleteDescription')}
        confirmLabel={t('labelTemplates.delete')}
        busy={busy !== undefined}
        error={
          deleteError === undefined ? undefined : (
            <span role='alert'>{deleteError}</span>
          )
        }
        onCancel={() => setDeleting(undefined)}
        onConfirm={() => void remove()}
      />
      <Outlet />
    </PageContainer>
  );
}
