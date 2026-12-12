import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, useRef, type ReactElement } from 'react';
import { useParams } from 'react-router';

import { Alert, AlertDescription } from '#components/ui/alert';
import { FormDialog } from '#components/erp/form-dialog';
import { FormRoute, RecordRoute } from '#components/erp/form-route';
import { useRecord } from '#components/erp/record';

import { CustomersClient, type CustomerDetail } from './client.js';
import { useCustomerDictionaries } from './dictionaries.js';
import { CustomerFields } from './form.js';
import {
  customerFieldErrors,
  customerFormOf,
  partialSaveError,
  updateInputOf,
  validateCustomer,
} from './model.js';
import { CUSTOMERS_RESOURCE } from './page-id.js';
import { emptySavedRows, saveRows } from './save-rows.js';

/**
 * 编辑客户（`/customers/:customerId/edit`）：叠在详情抽屉上的对话框，编码不能改。
 * 实体信息被客户与供应商档案共用；这家公司同时是供应商时，保存前明确提示名称会一起改。
 */
export default function CustomerEditPage(): ReactElement {
  const { customerId = '' } = useParams();
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new CustomersClient(api), [api]);
  const view = useCan({ resource: CUSTOMERS_RESOURCE, action: 'view' });
  const update = useCan({ resource: CUSTOMERS_RESOURCE, action: 'update' });
  const pending = view.isPending || update.isPending;
  const options = useCustomerDictionaries(update.can, pending);
  const record = useRecord<CustomerDetail>(
    `customers/${encodeURIComponent(customerId)}`,
    !pending && view.can,
  );
  const savedRef = useRef(emptySavedRows());

  return (
    <FormRoute
      title={t('customers.form.editTitle')}
      pending={pending}
      allowed={update.can}
    >
      <RecordRoute title={t('customers.form.editTitle')} record={record}>
        {(customer) => (
          <CustomerEditDialog
            key={`${customer.updatedAt}:${customer.id}`}
            customer={customer}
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

function CustomerEditDialog({
  customer,
  client,
  options,
  t,
  notify,
  saved,
}: {
  readonly customer: CustomerDetail;
  readonly client: CustomersClient;
  readonly options: ReturnType<typeof useCustomerDictionaries>;
  readonly t: (key: string, options?: Record<string, unknown>) => string;
  readonly notify: (message: string) => void;
  readonly saved: ReturnType<typeof emptySavedRows>;
}): ReactElement {
  // 同侧详情回布尔标志：销售没有 suppliers.view 也不需要跨侧读，旧适配层的窄标志已下线。
  const alsoSupplier = customer.alsoSupplier === true;

  return (
    <FormDialog
      title={t('customers.form.editTitle')}
      description={t('customers.form.editDescription', { code: customer.code })}
      submitLabel={t('erp.actions.save')}
      initialValues={customerFormOf(customer)}
      validate={(values) => validateCustomer(values, t)}
      fieldErrors={customerFieldErrors}
      save={async (values) => {
        const updated = await client.update(
          customer.id,
          updateInputOf(values, customer),
        );
        const failed = await saveRows(client, customer.id, values, saved, t, customer);
        if (failed.length > 0) throw partialSaveError(failed, t);
        return updated;
      }}
      onSuccess={(updated) => {
        notify(t('customers.savedToast', { name: updated.name }));
        if (updated.sharedWithSupplier === true)
          notify(t('customers.sharedEditToast'));
      }}
    >
      {(form) => (
        <div className='flex flex-col gap-4'>
          {alsoSupplier ? (
            <Alert>
              <AlertDescription>{t('customers.sharedWarning')}</AlertDescription>
            </Alert>
          ) : null}
          <CustomerFields form={form} customer={customer} options={options} />
        </div>
      )}
    </FormDialog>
  );
}
