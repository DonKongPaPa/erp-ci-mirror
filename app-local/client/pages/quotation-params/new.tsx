import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, type ReactElement } from 'react';

import { FormDialog } from '#components/erp/form-dialog';
import { FormRoute } from '#components/erp/form-route';

import { QuotationParamClient } from './client.js';
import { ParamFields } from './form.js';
import {
  EMPTY_PARAM_FORM,
  paramCreateInput,
  paramFieldErrors,
  validateParam,
} from './model.js';
import { QUOTATION_CONFIGS_RESOURCE } from './page-id.js';

/** 新建一条报价参数（`/quotation-params/new`），字段与默认值照旧系统新建弹窗。 */
export default function QuotationParamNewPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new QuotationParamClient(api), [api]);
  const create = useCan({ resource: QUOTATION_CONFIGS_RESOURCE, action: 'create' });
  const title = t('quotationParams.form.newTitle');
  return (
    <FormRoute title={title} pending={create.isPending} allowed={create.can}>
      <FormDialog
        title={title}
        description={t('quotationParams.form.description')}
        submitLabel={t('erp.actions.create')}
        initialValues={EMPTY_PARAM_FORM}
        validate={(values) => validateParam(values, t)}
        fieldErrors={paramFieldErrors}
        save={(values) => client.create(paramCreateInput(values))}
        onSuccess={(param) =>
          toaster.show({
            type: 'success',
            title: t('quotationParams.createdToast', { name: param.name }),
          })
        }
      >
        {(form) => <ParamFields form={form} />}
      </FormDialog>
    </FormRoute>
  );
}
