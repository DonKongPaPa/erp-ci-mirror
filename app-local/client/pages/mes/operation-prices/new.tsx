import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, type ReactElement } from 'react';
import { useSearchParams } from 'react-router';

import { AmountField } from '#components/erp/amount-field';
import { FormDialog, FormField, FormGrid } from '#components/erp/form-dialog';
import { FormRoute } from '#components/erp/form-route';
import { Input } from '#components/ui/input';
import { Textarea } from '#components/ui/textarea';

import { MesSettingsClient, type PriceRow } from '../client.js';
import { priceInput, validatePrice, type PriceFormValues } from '../model.js';
import { MES_RESOURCE } from '../page-id.js';

/** 工价按「物料 × 工序」upsert；编辑入口把这一对连同现值与备注带进来。 */
export default function MesOperationPricesNewPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const [params] = useSearchParams();
  const client = useMemo(() => new MesSettingsClient(api), [api]);
  const maintain = useCan({ resource: MES_RESOURCE, action: 'maintain' });
  const initial: PriceFormValues = {
    itemId: params.get('itemId') ?? '',
    operationId: params.get('operationId') ?? '',
    unitPrice: params.get('unitPrice') ?? '',
    note: params.get('note') ?? '',
  };
  const title = t('mesSettings.operationPrices.form.newTitle');
  return (
    <FormRoute
      title={title}
      pending={maintain.isPending}
      allowed={maintain.can}
    >
      <FormDialog<PriceFormValues, PriceRow>
        title={title}
        description={t('mesSettings.operationPrices.form.description')}
        submitLabel={t('erp.actions.create')}
        action='create'
        initialValues={initial}
        validate={(values) => validatePrice(values, t)}
        save={(values) => client.upsertPrice(priceInput(values))}
        onSuccess={() =>
          toaster.show({
            type: 'success',
            title: t('mesSettings.toasts.saved', { name: initial.itemId }),
          })
        }
      >
        {(form) => (
          <FormGrid>
            <FormField
              name='itemId'
              label={t('mesSettings.fields.itemId')}
              required
            >
              {(id, invalid) => (
                <Input
                  id={id}
                  value={form.values.itemId}
                  aria-invalid={invalid || undefined}
                  onChange={(event) => form.set('itemId', event.target.value)}
                />
              )}
            </FormField>
            <FormField
              name='operationId'
              label={t('mesSettings.fields.operationId')}
              required
            >
              {(id, invalid) => (
                <Input
                  id={id}
                  value={form.values.operationId}
                  aria-invalid={invalid || undefined}
                  onChange={(event) =>
                    form.set('operationId', event.target.value)
                  }
                />
              )}
            </FormField>
            <FormField
              name='unitPrice'
              label={t('mesSettings.fields.unitPrice')}
            >
              {(id) => (
                <AmountField
                  id={id}
                  label={t('mesSettings.fields.unitPrice')}
                  value={form.values.unitPrice}
                  onChange={(value) => form.set('unitPrice', value)}
                />
              )}
            </FormField>
            <FormField
              name='note'
              label={t('erp.fields.note')}
              className='sm:col-span-2'
            >
              {(id) => (
                <Textarea
                  id={id}
                  value={form.values.note}
                  maxLength={500}
                  onChange={(event) => form.set('note', event.target.value)}
                />
              )}
            </FormField>
          </FormGrid>
        )}
      </FormDialog>
    </FormRoute>
  );
}
