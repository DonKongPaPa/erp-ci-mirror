import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, type ReactElement } from 'react';
import { useSearchParams } from 'react-router';


import { Input } from '#components/ui/input';
import { DateField } from '#components/erp/date-field';
import { FormDialog, FormField, FormGrid } from '#components/erp/form-dialog';
import { FormRoute } from '#components/erp/form-route';
import { ItemSearchSelect } from '#components/erp/item-search-select';
import { NumberField } from '#components/erp/number-field';
import { PartnerSearchSelect } from '#components/erp/partner-search-select';
import { archiveSelectLabels } from '#components/erp/select-labels';

import { SupplierQuotationsClient } from './client.js';
import {
  createInputOf,
  emptyQuotationForm,
  quotationFieldErrors,
  validateQuotation,
} from './model.js';
import { SUPPLIER_QUOTATIONS_RESOURCE } from './page-id.js';

/**
 * 新建供应商报价（`/supplier-quotations/new`，R-071 条目 10 / R-015）。
 * 从供应商详情的「新建报价」进来时带 `?supplierId=` 预选供应商；保存后落在
 * 报价列表（带同样的筛选），新行就在列表最前面。附件走通用端点，弹窗不画上传区
 * （设计验收只要求建行；上传区归报价详情片）。
 */
export default function SupplierQuotationNewPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const [searchParams] = useSearchParams();
  const create = useCan({ resource: SUPPLIER_QUOTATIONS_RESOURCE, action: 'create' });
  const client = useMemo(() => new SupplierQuotationsClient(api), [api]);
  const supplierId = searchParams.get('supplierId') ?? '';
  // 预填只看进弹窗那一刻的地址；useState 只吃第一次的 initialValues，之后改地址不重置已填的表单。
  const initialValues = emptyQuotationForm(supplierId);

  return (
    <FormRoute
      title={t('supplierQuotations.newTitle')}
      pending={create.isPending}
      allowed={create.can}
    >
      <FormDialog
        title={t('supplierQuotations.newTitle')}
        description={t('supplierQuotations.form.description')}
        submitLabel={t('erp.actions.create')}
        initialValues={initialValues}
        validate={(values) => validateQuotation(values, t)}
        fieldErrors={quotationFieldErrors}
        save={async (values) => await client.create(createInputOf(values))}
        onSuccess={(created) => {
          toaster.show({
            type: 'success',
            title: t('supplierQuotations.createdToast', { no: created.quotationNo }),
          });
        }}
        successTo={() =>
          `/supplier-quotations${supplierId === '' ? '' : `?supplierId=${encodeURIComponent(supplierId)}`}`}
      >
        {(form) => (
          <FormGrid>
            <FormField name='supplierId' label={t('supplierQuotations.fields.supplier')}>
              {(id) => (
                <PartnerSearchSelect
                  id={id}
                  kind='supplier'
                  value={form.values.supplierId}
                  onChange={(next) => form.set('supplierId', next)}
                  labels={archiveSelectLabels(t, t('supplierQuotations.fields.supplier'))}
                />
              )}
            </FormField>
            <FormField name='itemId' label={t('supplierQuotations.fields.item')}>
              {(id) => (
                <ItemSearchSelect
                  id={id}
                  value={form.values.itemId}
                  onChange={(next) => form.set('itemId', next)}
                  labels={archiveSelectLabels(t, t('supplierQuotations.fields.item'))}
                />
              )}
            </FormField>
            <FormField name='quoteMethod' label={t('supplierQuotations.fields.quoteMethod')}>
              {(id, invalid) => (
                <Input
                  id={id}
                  aria-invalid={invalid}
                  value={form.values.quoteMethod}
                  placeholder={t('supplierQuotations.form.quoteMethodPlaceholder')}
                  onChange={(event) => form.set('quoteMethod', event.target.value)}
                />
              )}
            </FormField>
            <FormField name='quoteDate' label={t('supplierQuotations.fields.quoteDate')}>
              {(id, invalid) => (
                <DateField
                  id={id}
                  invalid={invalid}
                  value={form.values.quoteDate}
                  onChange={(next) => form.set('quoteDate', next)}
                />
              )}
            </FormField>
            <FormField name='validFrom' label={t('supplierQuotations.fields.validFrom')}>
              {(id, invalid) => (
                <DateField
                  id={id}
                  invalid={invalid}
                  value={form.values.validFrom}
                  onChange={(next) => form.set('validFrom', next)}
                />
              )}
            </FormField>
            <FormField name='validUntil' label={t('supplierQuotations.fields.validUntil')}>
              {(id, invalid) => (
                <DateField
                  id={id}
                  invalid={invalid}
                  value={form.values.validUntil}
                  onChange={(next) => form.set('validUntil', next)}
                />
              )}
            </FormField>
            <FormField name='price' label={t('supplierQuotations.fields.taxIncludedPrice')}>
              {(id, invalid) => (
                <NumberField
                  id={id}
                  label={t('supplierQuotations.fields.taxIncludedPrice')}
                  value={form.values.price}
                  onChange={(next) => form.set('price', next)}
                  min={0}
                  required
                  unit='¥'
                  error={invalid ? form.errors.price : undefined}
                />
              )}
            </FormField>
            <FormField name='remark' label={t('erp.fields.note')}>
              {(id, invalid) => (
                <Input
                  id={id}
                  aria-invalid={invalid}
                  value={form.values.remark}
                  onChange={(event) => form.set('remark', event.target.value)}
                />
              )}
            </FormField>
          </FormGrid>
        )}
      </FormDialog>
    </FormRoute>
  );
}
