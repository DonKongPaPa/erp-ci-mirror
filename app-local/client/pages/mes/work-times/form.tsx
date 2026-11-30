import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, type ReactElement } from 'react';
import { useLocation, useParams } from 'react-router';

import { FormDialog, FormField, FormGrid } from '#components/erp/form-dialog';
import { FormRoute, RecordRoute } from '#components/erp/form-route';
import { useListData } from '#hooks/use-list-data';
import { Input } from '#components/ui/input';

import { WorkTimesClient, type WorkTimeRow } from './client.js';
import type { EntityPage } from '#components/erp/list-state';
import { MES_RESOURCE } from '../page-id.js';

interface Values { code: string; workdays: string; workTime: string }

/** 新建与编辑共用：工作日 / 工作时间只存文本，旧系统控件形态没查到，不编造规则。 */
export function WorkTimeForm({ editing }: { readonly editing: boolean }): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const location = useLocation();
  const { entryId = '' } = useParams();
  const client = useMemo(() => new WorkTimesClient(api), [api]);
  const view = useCan({ resource: MES_RESOURCE, action: 'view' });
  const maintain = useCan({ resource: MES_RESOURCE, action: 'maintain' });
  const pending = view.isPending || maintain.isPending;
  const state = location.state as { entry?: WorkTimeRow } | null | undefined;
  const listed = state?.entry?.id === entryId ? state.entry : undefined;
  const needFetch = editing && listed === undefined && !pending && view.can;
  const fetched = useListData<EntityPage<WorkTimeRow>>('work-time-settings?active=all&pageSize=100&page=1', { active: needFetch });
  const row = listed ?? (needFetch ? fetched.data?.items.find((one) => one.id === entryId) : undefined);
  const title = t(editing ? 'workTimes.form.editTitle' : 'workTimes.form.newTitle');

  return (
    <FormRoute title={title} pending={pending} allowed={maintain.can}>
      <RecordRoute title={title} record={{ data: editing ? row : ({} as WorkTimeRow), loading: editing && row === undefined, error: needFetch ? fetched.error : undefined }}>
        {(record) => (
          <FormDialog<Values, WorkTimeRow>
            key={editing ? record.id : 'new'}
            title={title}
            description={t('workTimes.form.description')}
            submitLabel={t(editing ? 'erp.actions.save' : 'erp.actions.create')}
            action={editing ? 'save' : 'create'}
            initialValues={{
              code: editing ? record.code ?? '' : '',
              workdays: editing ? record.workdays ?? '' : '',
              workTime: editing ? record.workTime ?? '' : '',
            }}
            validate={(values) => {
              const errors: Record<string, string | undefined> = {};
              if (!values.code.trim()) errors.code = t('erp.form.required');
              return errors;
            }}
            save={(values) => editing
              ? client.update(record.id, { workdays: values.workdays || null, workTime: values.workTime || null })
              : client.create({ code: values.code.trim(), workdays: values.workdays || null, workTime: values.workTime || null })}
            onSuccess={() => toaster.show({ type: 'success', title: t('workTimes.toasts.saved') })}
          >
            {(form) => (
              <FormGrid>
                <FormField name='code' label={t('workTimes.fields.code')}>
                  {(id) => <Input id={id} aria-label={t('workTimes.fields.code')} value={form.values.code} onChange={(e) => form.set('code', e.target.value)} disabled={editing} />}
                </FormField>
                <FormField name='workdays' label={t('workTimes.fields.workdays')}>
                  {(id) => <Input id={id} aria-label={t('workTimes.fields.workdays')} value={form.values.workdays} onChange={(e) => form.set('workdays', e.target.value)} />}
                </FormField>
                <FormField name='workTime' label={t('workTimes.fields.workTime')}>
                  {(id) => <Input id={id} aria-label={t('workTimes.fields.workTime')} value={form.values.workTime} onChange={(e) => form.set('workTime', e.target.value)} />}
                </FormField>
              </FormGrid>
            )}
          </FormDialog>
        )}
      </RecordRoute>
    </FormRoute>
  );
}
