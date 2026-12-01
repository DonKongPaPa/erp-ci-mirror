import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, type ReactElement } from 'react';

import { FormDialog } from '#components/erp/form-dialog';
import { FormRoute } from '#components/erp/form-route';

import { QuotationFormulaClient } from './client.js';
import { FormulaFields } from './form.js';
import {
  EMPTY_FORMULA_FORM,
  formulaCreateInput,
  formulaFieldErrors,
  validateFormula,
} from './model.js';
import { QUOTATION_CONFIGS_RESOURCE } from './page-id.js';

/** 新建一条报价公式（`/quotation-formulas/new`），字段照旧系统新建弹窗。 */
export default function QuotationFormulaNewPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new QuotationFormulaClient(api), [api]);
  const create = useCan({ resource: QUOTATION_CONFIGS_RESOURCE, action: 'create' });
  const title = t('quotationFormulas.form.newTitle');
  return (
    <FormRoute title={title} pending={create.isPending} allowed={create.can}>
      <FormDialog
        title={title}
        description={t('quotationFormulas.form.description')}
        submitLabel={t('erp.actions.create')}
        initialValues={EMPTY_FORMULA_FORM}
        validate={(values) => validateFormula(values, t)}
        fieldErrors={formulaFieldErrors}
        save={(values) => client.create(formulaCreateInput(values))}
        onSuccess={(formula) =>
          toaster.show({
            type: 'success',
            title: t('quotationFormulas.createdToast', { name: formula.name }),
          })
        }
      >
        {(form) => <FormulaFields form={form} files={[]} />}
      </FormDialog>
    </FormRoute>
  );
}
