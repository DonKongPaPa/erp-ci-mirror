import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, type ReactElement } from 'react';

import { FormDialog, type FormApi } from '#components/erp/form-dialog';
import { FormRoute } from '#components/erp/form-route';
import { announceDataChange } from '#hooks/use-data-changes';

import { LabelTemplatesClient } from './client.js';
import { LabelTemplateFields } from './form.js';
import {
  EMPTY_LABEL_TEMPLATE_FORM,
  labelTemplateInput,
  validateLabelTemplate,
  type LabelTemplateFormValues,
} from './model.js';
import { BIZ_DICT_RESOURCE, LABEL_TEMPLATES_SCOPE } from './page-id.js';

/** 新建标签模板（`/settings/label-templates/new`）：盖在列表上的路由对话框。 */
export default function LabelTemplateNewPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new LabelTemplatesClient(api), [api]);
  const manage = useCan({ resource: BIZ_DICT_RESOURCE, action: 'manage' });
  const title = t('labelTemplates.form.newTitle');
  return (
    <FormRoute title={title} pending={manage.isPending} allowed={manage.can}>
      <FormDialog
        title={title}
        action='create'
        submitLabel={t('erp.actions.create')}
        initialValues={EMPTY_LABEL_TEMPLATE_FORM}
        validate={(values: LabelTemplateFormValues) =>
          validateLabelTemplate(values, {
            nameRequired: t('labelTemplates.errors.nameRequired'),
            sizeInvalid: t('labelTemplates.errors.sizeInvalid'),
            fieldsInvalid: t('labelTemplates.errors.fieldsInvalid'),
          })
        }
        save={(values: LabelTemplateFormValues) => client.create(labelTemplateInput(values))}
        onSuccess={(template) => {
          announceDataChange({ scopes: [LABEL_TEMPLATES_SCOPE] });
          toaster.show({
            type: 'success',
            title: t('labelTemplates.created', { name: template.name }),
          });
        }}
      >
        {(form: FormApi<LabelTemplateFormValues>) => <LabelTemplateFields form={form} />}
      </FormDialog>
    </FormRoute>
  );
}
