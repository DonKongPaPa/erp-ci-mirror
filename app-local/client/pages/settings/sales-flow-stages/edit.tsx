import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, type ReactElement } from 'react';
import { useParams } from 'react-router';

import {
  FormDialog,
  type FormApi,
} from '#components/erp/form-dialog';
import { FormRoute, RecordRoute } from '#components/erp/form-route';
import { useListData } from '#hooks/use-list-data';
import { announceDataChange } from '#hooks/use-data-changes';

import {
  FlowStagesClient,
  type FlowStage,
} from './client.js';
import { StageFields } from './form.js';
import {
  stageCopy,
  validateStage,
  type StageFormValues,
} from './model.js';
import {
  SALES_FLOW_STAGES_RESOURCE,
  SALES_FLOW_STAGES_SCOPE,
} from './page-id.js';

/** 编辑阶段：没有详情端点，从列表按地址上的 id 取那一行；停用不在这里做。 */
export default function SalesFlowStageEditPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const { stageId = '' } = useParams();
  const client = useMemo(() => new FlowStagesClient(api), [api]);
  const view = useCan({ resource: SALES_FLOW_STAGES_RESOURCE, action: 'view' });
  const update = useCan({
    resource: SALES_FLOW_STAGES_RESOURCE,
    action: 'update',
  });
  const list = useListData<{ items: readonly FlowStage[] }>(
    'sales-flow-stages',
    { active: !view.isPending, scopes: [SALES_FLOW_STAGES_SCOPE] },
  );
  const title = t('salesFlowStages.form.editTitle');
  const found = list.data?.items.find((row) => row.id === stageId);
  const record = {
    data: found,
    error:
      list.error ??
      (!list.loading && found === undefined
        ? new Error('sales flow stage not found')
        : undefined),
    loading: list.loading,
  };
  return (
    <FormRoute
      title={title}
      pending={view.isPending || update.isPending}
      allowed={view.can && update.can}
    >
      <RecordRoute title={title} record={record}>
        {(stage) => (
          <FormDialog
            title={title}
            submitLabel={t('erp.actions.save')}
            initialValues={{
              code: stage.code,
              name: stage.name,
              sort: String(stage.sort),
            }}
            validate={(values: StageFormValues) =>
              validateStage(values, stageCopy(t))
            }
            save={(values: StageFormValues) =>
              client.update(stage.id, {
                name: values.name.trim(),
                ...(values.sort.trim() && Number(values.sort) !== stage.sort
                  ? { sort: Number(values.sort) }
                  : {}),
              })
            }
            onSuccess={(saved) => {
              announceDataChange({ scopes: [SALES_FLOW_STAGES_SCOPE] });
              toaster.show({
                type: 'success',
                title: t('salesFlowStages.savedToast', { name: saved.name }),
              });
            }}
          >
            {(form: FormApi<StageFormValues>) => (
              <StageFields form={form} entry={stage} />
            )}
          </FormDialog>
        )}
      </RecordRoute>
    </FormRoute>
  );
}
