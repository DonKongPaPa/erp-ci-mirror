import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, type ReactElement } from 'react';
import { useParams } from 'react-router';

import type { EntityPage } from '#components/erp/list-state';
import { FormDialog } from '#components/erp/form-dialog';
import { FormRoute, RecordRoute } from '#components/erp/form-route';
import { useListData } from '#hooks/use-list-data';

import { QuotationFormulaClient, type QuotationFormula } from './client.js';
import { FormulaFields } from './form.js';
import {
  formulaFieldErrors,
  formulaFormOf,
  formulaUpdateInput,
  validateFormula,
} from './model.js';
import { QUOTATION_CONFIGS_RESOURCE } from './page-id.js';

/**
 * 编辑一条报价公式（`/quotation-formulas/:formulaId/edit`）：没有单条详情端点，
 * 用列表（最新在前、一次取 100 条）按 id 找回；附件与公式文本随行一起带回。
 */
export default function QuotationFormulaEditPage(): ReactElement {
  const { formulaId = '' } = useParams();
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new QuotationFormulaClient(api), [api]);
  const view = useCan({ resource: QUOTATION_CONFIGS_RESOURCE, action: 'view' });
  const update = useCan({ resource: QUOTATION_CONFIGS_RESOURCE, action: 'update' });
  const pending = view.isPending || update.isPending;
  const needFetch = !pending && view.can;
  const listed = useListData<EntityPage<QuotationFormula>>(
    'quotation-formulas?pageSize=100',
    { active: needFetch },
  );
  const formula = (listed.data?.items ?? []).find((row) => row.id === formulaId);
  const title = t('quotationFormulas.form.editTitle');
  return (
    <FormRoute title={title} pending={pending} allowed={update.can}>
      <RecordRoute
        title={title}
        record={{
          data: formula,
          loading: formula === undefined && (needFetch || pending),
          error: needFetch ? listed.error : undefined,
        }}
      >
        {(formula) => (
          <FormDialog
            key={formula.updatedAt}
            title={title}
            description={t('quotationFormulas.form.editDescription', {
              name: formula.name,
            })}
            submitLabel={t('erp.actions.save')}
            initialValues={formulaFormOf(formula)}
            validate={(values) => validateFormula(values, t)}
            fieldErrors={formulaFieldErrors}
            save={(values) => client.update(formula.id, formulaUpdateInput(values))}
            onSuccess={(saved) =>
              toaster.show({
                type: 'success',
                title: t('quotationFormulas.savedToast', { name: saved.name }),
              })
            }
          >
            {(form) => <FormulaFields form={form} files={formula.files} />}
          </FormDialog>
        )}
      </RecordRoute>
    </FormRoute>
  );
}
