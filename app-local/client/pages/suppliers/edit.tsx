import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, useRef, type ReactElement } from 'react';
import { useParams } from 'react-router';

import { Alert, AlertDescription } from '#components/ui/alert';
import { FormDialog } from '#components/erp/form-dialog';
import { FormRoute, RecordRoute } from '#components/erp/form-route';
import { useRecord } from '#components/erp/record';

import { SuppliersClient, type SupplierDetail } from './client.js';
import { useSupplierDictionaries } from './dictionaries.js';
import { SupplierFields } from './form.js';
import {
  partialSaveError,
  supplierFieldErrors,
  supplierFormOf,
  updateInputOf,
  validateSupplier,
} from './model.js';
import { SUPPLIERS_RESOURCE } from './page-id.js';
import { emptySavedRows, saveRows } from './save-rows.js';

/**
 * 编辑供应商（`/suppliers/:supplierId/edit`）：叠在详情抽屉上的对话框，编码不能改。
 * 实体信息被客户与供应商档案共用；这家公司同时是客户时，保存前明确提示名称会一起改。
 */
export default function SupplierEditPage(): ReactElement {
  const { supplierId = '' } = useParams();
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new SuppliersClient(api), [api]);
  const view = useCan({ resource: SUPPLIERS_RESOURCE, action: 'view' });
  const update = useCan({ resource: SUPPLIERS_RESOURCE, action: 'update' });
  const pending = view.isPending || update.isPending;
  const options = useSupplierDictionaries(update.can, pending);
  const record = useRecord<SupplierDetail>(
    `suppliers/${encodeURIComponent(supplierId)}`,
    !pending && view.can,
  );
  const savedRef = useRef(emptySavedRows());

  return (
    <FormRoute
      title={t('suppliers.form.editTitle')}
      pending={pending}
      allowed={update.can}
    >
      <RecordRoute title={t('suppliers.form.editTitle')} record={record}>
        {(supplier) => (
          <SupplierEditDialog
            key={`${supplier.updatedAt}:${supplier.id}`}
            supplier={supplier}
            client={client}
            options={options}
            t={t}
            notify={(message) => toaster.show({ type: 'success', title: message })}
            saved={savedRef.current}
          />
        )}
      </RecordRoute>
    </FormRoute>
  );
}

function SupplierEditDialog({
  supplier,
  client,
  options,
  t,
  notify,
  saved,
}: {
  readonly supplier: SupplierDetail;
  readonly client: SuppliersClient;
  readonly options: ReturnType<typeof useSupplierDictionaries>;
  readonly t: (key: string, options?: Record<string, unknown>) => string;
  readonly notify: (message: string) => void;
  readonly saved: ReturnType<typeof emptySavedRows>;
}): ReactElement {
  // 同侧详情回布尔标志：采购没有 customers.view 也不需要跨侧读，旧适配层的窄标志已下线。
  const alsoCustomer = supplier.alsoCustomer === true;

  return (
    <FormDialog
      title={t('suppliers.form.editTitle')}
      description={t('suppliers.form.editDescription', { code: supplier.code })}
      submitLabel={t('erp.actions.save')}
      initialValues={supplierFormOf(supplier)}
      validate={(values) => validateSupplier(values, t)}
      fieldErrors={supplierFieldErrors}
      save={async (values) => {
        const updated = await client.update(
          supplier.id,
          updateInputOf(values, supplier),
        );
        const failed = await saveRows(client, supplier.id, values, saved, t, supplier);
        if (failed.length > 0) throw partialSaveError(failed, t);
        return updated;
      }}
      onSuccess={(updated) => {
        notify(t('suppliers.savedToast', { name: updated.name }));
        if (updated.sharedWithCustomer === true)
          notify(t('suppliers.sharedEditToast'));
      }}
    >
      {(form) => (
        <div className='flex flex-col gap-4'>
          {alsoCustomer ? (
            <Alert>
              <AlertDescription>{t('suppliers.sharedWarning')}</AlertDescription>
            </Alert>
          ) : null}
          <SupplierFields form={form} supplier={supplier} options={options} />
        </div>
      )}
    </FormDialog>
  );
}
