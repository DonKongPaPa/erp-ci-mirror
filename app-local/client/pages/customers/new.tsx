import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, useRef, type ReactElement } from 'react';

import { FormDialog } from '#components/erp/form-dialog';
import { FormRoute } from '#components/erp/form-route';

import { CustomersClient } from './client.js';
import { useCustomerDictionaries } from './dictionaries.js';
import { CustomerFields } from './form.js';
import {
  createInputOf,
  customerFieldErrors,
  emptyCustomerForm,
  partialSaveError,
  updateInputOf,
  validateCustomer,
} from './model.js';
import { CUSTOMERS_RESOURCE } from './page-id.js';
import { emptySavedRows, saveRows } from './save-rows.js';

/**
 * 新建客户（`/customers/new`）：先建档案，再逐条写联系人与地址（创建端点不收嵌套行）。
 * 某几行没存上时留在页面上，提示是哪几行；重试只补没存上的行，不重复建档案或重复写已成功的行。
 * 全部存上后落在新客户的详情页（用创建回包的 id 拼）：导航交给 `successTo` 在对话框
 * 关掉之后做，写在 onSuccess 里会被关闭对话框的「回父路由」replace 回列表。
 */
export default function CustomerNewPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new CustomersClient(api), [api]);
  const create = useCan({ resource: CUSTOMERS_RESOURCE, action: 'create' });
  const options = useCustomerDictionaries(create.can, create.isPending);
  // 重试时档案已经建好，记下 id 与已成功的行，避免重复建与重复写。
  const createdIdRef = useRef<string | undefined>(undefined);
  const savedRef = useRef(emptySavedRows());

  return (
    <FormRoute
      title={t('customers.newTitle')}
      pending={create.isPending}
      allowed={create.can}
    >
      <FormDialog
        title={t('customers.newTitle')}
        description={t('erp.form.codeIssued')}
        submitLabel={t('erp.actions.create')}
        initialValues={emptyCustomerForm()}
        validate={(values) => validateCustomer(values, t)}
        fieldErrors={customerFieldErrors}
        save={async (values) => {
          let id = createdIdRef.current;
          let created;
          let original;
          if (id === undefined) {
            created = await client.create(createInputOf(values));
            id = created.id;
            createdIdRef.current = id;
          } else {
            original = await client.get(id);
            created = await client.update(id, updateInputOf(values, original));
          }
          // 重试时用刚读回的详情比对：上一次已存上、这次被删掉的行要发 DELETE。
          const failed = await saveRows(client, id, values, savedRef.current, t, original);
          if (failed.length > 0) throw partialSaveError(failed, t);
          return created;
        }}
        onSuccess={(created) => {
          const linked = created.linkedExistingEntity === true;
          toaster.show({
            type: 'success',
            title: linked
              ? t('customers.createdLinkedToast', { name: created.name })
              : t('customers.createdToast', { name: created.name }),
          });
          if (created.linkedEntityIsSupplier === true)
            toaster.show({
              type: 'info',
              title: t('customers.linkedSupplierToast'),
            });
        }}
        successTo={(created) => `/customers/${encodeURIComponent(created.id)}`}
      >
        {(form) => <CustomerFields form={form} options={options} />}
      </FormDialog>
    </FormRoute>
  );
}
