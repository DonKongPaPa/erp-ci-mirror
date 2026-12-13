import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, type ReactElement } from 'react';
import { useParams } from 'react-router';

import { FormDialog, type FormApi } from '#components/erp/form-dialog';
import { FormRoute, RecordRoute } from '#components/erp/form-route';
import { useListData } from '#hooks/use-list-data';
import { announceDataChange } from '#hooks/use-data-changes';
import type { LabelTemplate } from '#lib/label-templates';

import { LabelTemplatesClient } from './client.js';
import { LabelTemplateFields } from './form.js';
import {
  labelTemplateFormOf,
  labelTemplateInput,
  validateLabelTemplate,
  type LabelTemplateFormValues,
} from './model.js';
import { BIZ_DICT_RESOURCE, LABEL_TEMPLATES_SCOPE } from './page-id.js';

/** 编辑标签模板：没有详情端点，从列表按地址上的 id 取那一行。 */
export default function LabelTemplateEditPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const { templateId = '' } = useParams();
  const client = useMemo(() => new LabelTemplatesClient(api), [api]);
  const manage = useCan({ resource: BIZ_DICT_RESOURCE, action: 'manage' });
  const list = useListData<{ items: readonly LabelTemplate[] }>(
    'label-templates',
    { active: !manage.isPending, scopes: [LABEL_TEMPLATES_SCOPE] },
  );
  const title = t('labelTemplates.form.editTitle');
  const found = list.data?.items.find((row) => row.id === templateId);
  const record = {
    data: found,
    error:
      list.error ??
      (!list.loading && found === undefined
        ? new Error('label template not found')
        : undefined),
    loading: list.loading,
  };
  return (
    <FormRoute title={title} pending={manage.isPending} allowed={manage.can}>
      <RecordRoute title={title} record={record}>
        {(template) => (
          <FormDialog
            title={title}
            submitLabel={t('erp.actions.save')}
            initialValues={labelTemplateFormOf(template)}
            validate={(values: LabelTemplateFormValues) =>
              validateLabelTemplate(values, {
                nameRequired: t('labelTemplates.errors.nameRequired'),
                sizeInvalid: t('labelTemplates.errors.sizeInvalid'),
                fieldsInvalid: t('labelTemplates.errors.fieldsInvalid'),
              })
            }
            save={(values: LabelTemplateFormValues) =>
              client.update(template.id, labelTemplateInput(values))
            }
            onSuccess={(saved) => {
              announceDataChange({ scopes: [LABEL_TEMPLATES_SCOPE] });
              toaster.show({
                type: 'success',
                title: t('labelTemplates.saved', { name: saved.name }),
              });
            }}
          >
            {(form: FormApi<LabelTemplateFormValues>) => <LabelTemplateFields form={form} />}
          </FormDialog>
        )}
      </RecordRoute>
    </FormRoute>
  );
}
