import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, type ReactElement } from 'react';
import { useParams } from 'react-router';

import type { EntityPage } from '#components/erp/list-state';
import { FormDialog } from '#components/erp/form-dialog';
import { FormRoute, RecordRoute } from '#components/erp/form-route';
import { useListData } from '#hooks/use-list-data';

import { QuotationParamClient, type QuotationParam } from './client.js';
import { ParamFields } from './form.js';
import {
  paramFieldErrors,
  paramFormOf,
  paramUpdateInput,
  validateParam,
} from './model.js';
import { QUOTATION_CONFIGS_RESOURCE } from './page-id.js';

/**
 * 编辑一条报价参数（`/quotation-params/:paramId/edit`）：R-022 复刻补齐没有单条详情端点，
 * 用列表（最新在前、一次取 100 条）按 id 找回那一行；直接敲地址或刷新也能用。
 */
export default function QuotationParamEditPage(): ReactElement {
  const { paramId = '' } = useParams();
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new QuotationParamClient(api), [api]);
  const view = useCan({ resource: QUOTATION_CONFIGS_RESOURCE, action: 'view' });
  const update = useCan({ resource: QUOTATION_CONFIGS_RESOURCE, action: 'update' });
  const pending = view.isPending || update.isPending;
  const needFetch = !pending && view.can;
  const listed = useListData<EntityPage<QuotationParam>>(
    'quotation-params?pageSize=100',
    { active: needFetch },
  );
  const param = (listed.data?.items ?? []).find((row) => row.id === paramId);
  const title = t('quotationParams.form.editTitle');
  return (
    <FormRoute title={title} pending={pending} allowed={update.can}>
      <RecordRoute
        title={title}
        record={{
          data: param,
          loading: param === undefined && (needFetch || pending),
          error: needFetch ? listed.error : undefined,
        }}
      >
        {(param) => (
          <FormDialog
            key={param.updatedAt}
            title={title}
            description={t('quotationParams.form.editDescription', {
              name: param.name,
            })}
            submitLabel={t('erp.actions.save')}
            initialValues={paramFormOf(param)}
            validate={(values) => validateParam(values, t)}
            fieldErrors={paramFieldErrors}
            save={(values) => client.update(param.id, paramUpdateInput(values))}
            onSuccess={(saved) =>
              toaster.show({
                type: 'success',
                title: t('quotationParams.savedToast', { name: saved.name }),
              })
            }
          >
            {(form) => <ParamFields form={form} />}
          </FormDialog>
        )}
      </RecordRoute>
    </FormRoute>
  );
}
