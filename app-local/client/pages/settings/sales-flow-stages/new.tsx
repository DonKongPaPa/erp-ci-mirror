import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, type ReactElement } from 'react';

import {
  FormDialog,
  type FormApi,
} from '#components/erp/form-dialog';
import { FormRoute } from '#components/erp/form-route';
import { announceDataChange } from '#hooks/use-data-changes';

import { FlowStagesClient } from './client.js';
import { StageFields } from './form.js';
import {
  EMPTY_STAGE_FORM,
  stageCopy,
  stageCreateInput,
  validateStage,
  type StageFormValues,
} from './model.js';
import {
  SALES_FLOW_STAGES_RESOURCE,
  SALES_FLOW_STAGES_SCOPE,
} from './page-id.js';

/** 新建阶段（`/settings/sales-flow-stages/new`）：盖在列表上的路由对话框。 */
export default function SalesFlowStageNewPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new FlowStagesClient(api), [api]);
  const create = useCan({ resource: SALES_FLOW_STAGES_RESOURCE, action: 'create' });
  const title = t('salesFlowStages.form.newTitle');
  return (
    <FormRoute
      title={title}
      pending={create.isPending}
      allowed={create.can}
    >
      <FormDialog
        title={title}
        description={t('salesFlowStages.form.codeHint')}
        action='create'
        submitLabel={t('erp.actions.create')}
        initialValues={EMPTY_STAGE_FORM}
        validate={(values: StageFormValues) =>
          validateStage(values, stageCopy(t))
        }
        save={(values: StageFormValues) => client.create(stageCreateInput(values))}
        onSuccess={(stage) => {
          announceDataChange({ scopes: [SALES_FLOW_STAGES_SCOPE] });
          toaster.show({
            type: 'success',
            title: t('salesFlowStages.createdToast', { name: stage.name }),
          });
        }}
      >
        {(form: FormApi<StageFormValues>) => <StageFields form={form} />}
      </FormDialog>
    </FormRoute>
  );
}
