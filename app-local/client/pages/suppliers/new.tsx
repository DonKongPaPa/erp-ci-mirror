import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useMemo, useRef, type ReactElement } from 'react';

import { FormDialog } from '#components/erp/form-dialog';
import { FormRoute } from '#components/erp/form-route';

import { SuppliersClient } from './client.js';
import { useSupplierDictionaries } from './dictionaries.js';
import { SupplierFields } from './form.js';
import {
  createInputOf,
  emptySupplierForm,
  partialSaveError,
  supplierFieldErrors,
  updateInputOf,
  validateSupplier,
} from './model.js';
import { SUPPLIERS_RESOURCE } from './page-id.js';
import { emptySavedRows, saveRows } from './save-rows.js';

/**
 * 新建供应商（`/suppliers/new`）：先建档案，再逐条写联系人（创建端点不收嵌套行）。
 * 某几行没存上时留在页面上，提示是哪几行；重试只补没存上的行，不重复建档案或重复写已成功的行。
 * 名称与税号和已有实体一致时服务端会挂到同一实体并带回标记，页面按回包提示。
 * 全部存上后落在新供应商的详情页：导航交给 `successTo` 在对话框关掉之后做。
 */
export default function SupplierNewPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new SuppliersClient(api), [api]);
  const create = useCan({ resource: SUPPLIERS_RESOURCE, action: 'create' });
  const options = useSupplierDictionaries(create.can, create.isPending);
  // 重试时档案已经建好，记下 id 与已成功的行，避免重复建与重复写。
  const createdIdRef = useRef<string | undefined>(undefined);
  const savedRef = useRef(emptySavedRows());

  return (
    <FormRoute
      title={t('suppliers.newTitle')}
      pending={create.isPending}
      allowed={create.can}
    >
      <FormDialog
        title={t('suppliers.newTitle')}
        description={t('erp.form.codeIssued')}
        submitLabel={t('erp.actions.create')}
        initialValues={emptySupplierForm()}
        validate={(values) => validateSupplier(values, t)}
        fieldErrors={supplierFieldErrors}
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
              ? t('suppliers.createdLinkedToast', { name: created.name })
              : t('suppliers.createdToast', { name: created.name }),
          });
          if (created.linkedEntityIsCustomer === true)
            toaster.show({
              type: 'info',
              title: t('suppliers.linkedCustomerToast'),
            });
        }}
        successTo={(created) => `/suppliers/${encodeURIComponent(created.id)}`}
      >
        {(form) => <SupplierFields form={form} options={options} />}
      </FormDialog>
    </FormRoute>
  );
}
