import { useTranslation } from '@nocobase/i18n/client';
import { PlusIcon, Trash2Icon } from 'lucide-react';
import type { ReactElement } from 'react';

import {
  CheckRow,
  FormApi,
  FormField,
  FormGrid,
  ReadonlyField,
} from '#components/erp/form-dialog';
import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';
import { Textarea } from '#components/ui/textarea';

import { DocFilesPanel } from '#components/erp/doc-files-panel';

import { FormSelect } from '../items/form-parts.js';
import { useDesktopAutofocus } from '../../hooks/use-desktop-autofocus.js';
import type { SupplierDetail } from './client.js';
import type { SupplierDictionaries } from './dictionaries.js';
import { supplierOptions } from './dictionaries.js';
import type { SupplierFormValues } from './model.js';
import { contactRowOf, customFieldRowOf } from './model.js';

/**
 * 供应商表单字段，新建与编辑共用。实体信息与档案字段来自两个地方：名称、税号、地址、
 * 电话、邮箱在往来实体上；编码、供应商分组、采购员、收款三列、备注、状态在供应商档案上。
 *
 * 联系人是供应商档案自己的小表（没有交货地址）：可增行、删行。创建端点不收嵌套行，
 * 由 new/edit 页先建档案再逐条写；哪一行没存上会留在页面上说明（不静默丢）。
 */
export function SupplierFields({
  form,
  supplier,
  options,
}: {
  readonly form: FormApi<SupplierFormValues>;
  /** 传了就是编辑：编码只读，来自服务端回包。 */
  readonly supplier?: SupplierDetail;
  readonly options: SupplierDictionaries;
}): ReactElement {
  const { t } = useTranslation();
  const firstInputRef = useDesktopAutofocus();
  const values = form.values;
  const { groups, people } = supplierOptions(
    options,
    values.group,
    (key) => t(key),
  );
  const entityTypes = [
    { value: 'company', label: t('suppliers.entityType.company') },
    { value: 'person', label: t('suppliers.entityType.person') },
  ] as const;
  const statuses = [
    { value: 'active', label: t('erp.status.active') },
    { value: 'inactive', label: t('erp.status.inactive') },
  ] as const;

  const text = (
    name: 'taxId' | 'registeredAddress' | 'phone' | 'email',
    label: string,
  ) => (
    <FormField
      name={name}
      label={label}
      className={name === 'registeredAddress' ? 'sm:col-span-2' : undefined}
    >
      {(id, invalid) => (
        <Input
          id={id}
          aria-invalid={invalid}
          value={values[name]}
          onChange={(event) => form.set(name, event.target.value)}
        />
      )}
    </FormField>
  );

  return (
    <div className='flex flex-col gap-6'>
      <FormGrid>
        <FormField
          name='name'
          label={t('erp.fields.name')}
          required
          className='sm:col-span-2'
        >
          {(id, invalid) => (
            <Input
              ref={firstInputRef}
              id={id}
              aria-invalid={invalid}
              value={values.name}
              onChange={(event) => form.set('name', event.target.value)}
            />
          )}
        </FormField>
        <FormField name='entityType' label={t('suppliers.fields.entityType')}>
          {(id, invalid) => (
            <FormSelect
              id={id}
              invalid={invalid}
              value={values.entityType}
              options={entityTypes}
              onChange={(next) =>
                form.set('entityType', next === 'person' ? 'person' : 'company')
              }
            />
          )}
        </FormField>
        {supplier ? (
          <ReadonlyField label={t('erp.fields.code')} value={supplier.code} />
        ) : (
          <div />
        )}
        {text('taxId', t('erp.fields.taxId'))}
        {text('phone', t('erp.fields.phone'))}
        {text('email', t('erp.fields.email'))}
        {text('registeredAddress', t('erp.fields.address'))}
      </FormGrid>

      <FormGrid>
        <FormField name='group' label={t('suppliers.fields.group')}>
          {(id, invalid) => (
            <FormSelect
              id={id}
              invalid={invalid}
              value={values.group}
              options={groups}
              onChange={(next) => form.set('group', next)}
            />
          )}
        </FormField>
        <FormField name='buyerUserId' label={t('suppliers.fields.buyer')}>
          {(id, invalid) => (
            <FormSelect
              id={id}
              invalid={invalid}
              value={values.buyerUserId}
              options={people}
              onChange={(next) => form.set('buyerUserId', next)}
            />
          )}
        </FormField>
        <FormField name='payeeAccountNo' label={t('suppliers.fields.payeeAccountNo')}>
          {(id, invalid) => (
            <Input
              id={id}
              aria-invalid={invalid}
              value={values.payeeAccountNo}
              onChange={(event) => form.set('payeeAccountNo', event.target.value)}
            />
          )}
        </FormField>
        <FormField name='payeeBankName' label={t('suppliers.fields.payeeBankName')}>
          {(id, invalid) => (
            <Input
              id={id}
              aria-invalid={invalid}
              value={values.payeeBankName}
              onChange={(event) => form.set('payeeBankName', event.target.value)}
            />
          )}
        </FormField>
        <FormField name='payeeBankCode' label={t('suppliers.fields.payeeBankCode')}>
          {(id, invalid) => (
            <Input
              id={id}
              aria-invalid={invalid}
              value={values.payeeBankCode}
              onChange={(event) => form.set('payeeBankCode', event.target.value)}
            />
          )}
        </FormField>
        <FormField name='legalPerson' label={t('suppliers.fields.legalPerson')}>
          {(id, invalid) => (
            <Input
              id={id}
              aria-invalid={invalid}
              value={values.legalPerson}
              onChange={(event) => form.set('legalPerson', event.target.value)}
            />
          )}
        </FormField>
        <FormField name='status' label={t('erp.fields.status')}>
          {(id, invalid) => (
            <FormSelect
              id={id}
              invalid={invalid}
              value={values.status}
              options={statuses}
              onChange={(next) =>
                form.set('status', next === 'inactive' ? 'inactive' : 'active')
              }
            />
          )}
        </FormField>
        <FormField
          name='note'
          label={t('erp.fields.note')}
          className='sm:col-span-2'
        >
          {(id, invalid) => (
            <Textarea
              id={id}
              rows={2}
              aria-invalid={invalid}
              value={values.note}
              onChange={(event) => form.set('note', event.target.value)}
            />
          )}
        </FormField>
      </FormGrid>

      <section aria-label={t('suppliers.custom.title')} className='flex flex-col gap-2'>
        <div className='flex items-center justify-between gap-2'>
          <h3 className='text-sm font-medium'>{t('suppliers.custom.title')}</h3>
          <Button type='button' size='sm' variant='outline'
            onClick={() => form.set('customFields',
              [...values.customFields, customFieldRowOf()])}>
            <PlusIcon aria-hidden='true' />
            {t('suppliers.custom.add')}
          </Button>
        </div>
        {form.errors.customFields ? (
          <p role='alert' className='text-sm text-destructive'>
            {form.errors.customFields}
          </p>
        ) : null}
        {values.customFields.map((row, index) => (
          <div key={row.key} className='flex items-end gap-2'>
            <Input className='min-w-0 flex-1'
              aria-label={`${t('suppliers.custom.name')} ${index + 1}`}
              value={row.name}
              onChange={(event) => form.set('customFields', [
                ...values.customFields.slice(0, index),
                { ...row, name: event.target.value },
                ...values.customFields.slice(index + 1),
              ])} />
            <Input className='min-w-0 flex-1'
              aria-label={`${t('suppliers.custom.value')} ${index + 1}`}
              value={row.value}
              onChange={(event) => form.set('customFields', [
                ...values.customFields.slice(0, index),
                { ...row, value: event.target.value },
                ...values.customFields.slice(index + 1),
              ])} />
            <Button type='button' variant='ghost' size='sm'
              aria-label={`${t('suppliers.custom.remove')} ${index + 1}`}
              onClick={() => form.set('customFields',
                values.customFields.filter((entry) => entry.key !== row.key))}>
              <Trash2Icon aria-hidden='true' />
            </Button>
          </div>
        ))}
        <div className='flex flex-col gap-2'>
          <span className='text-sm font-medium'>{t('suppliers.attachments')}</span>
          <DocFilesPanel
            files={supplier?.files ?? []}
            ids={values.fileIds}
            onChange={(ids) => form.set('fileIds', [...ids])}
          />
        </div>
      </section>

      <section aria-label={t('suppliers.contacts')} className='flex flex-col gap-2'>
        <div className='flex items-center justify-between gap-2'>
          <h3 className='text-sm font-medium'>{t('suppliers.contacts')}</h3>
          <Button
            type='button'
            size='sm'
            variant='outline'
            onClick={() =>
              form.set('contacts', [...values.contacts, contactRowOf()])
            }
          >
            <PlusIcon aria-hidden='true' />
            {t('suppliers.contact.add')}
          </Button>
        </div>
        {form.errors.contacts ? (
          <p role='alert' className='text-sm text-destructive'>
            {form.errors.contacts}
          </p>
        ) : null}
        {values.contacts.length === 0 ? (
          <p className='text-sm text-muted-foreground'>
            {t('suppliers.contact.empty')}
          </p>
        ) : (
          <div className='flex flex-col gap-3'>
            {values.contacts.map((row, index) => (
              <div
                key={row.key}
                className='grid gap-2 rounded-lg border p-3 sm:grid-cols-2'
              >
                <Input
                  aria-label={`${t('erp.fields.name')} ${index + 1}`}
                  aria-invalid={form.errors[`contacts.${row.key}.name`] !== undefined}
                  value={row.name}
                  onChange={(event) =>
                    form.set('contacts', [
                      ...values.contacts.slice(0, index),
                      { ...row, name: event.target.value },
                      ...values.contacts.slice(index + 1),
                    ])
                  }
                />
                <Input
                  aria-label={`${t('suppliers.contact.title')} ${index + 1}`}
                  value={row.title}
                  onChange={(event) =>
                    form.set('contacts', [
                      ...values.contacts.slice(0, index),
                      { ...row, title: event.target.value },
                      ...values.contacts.slice(index + 1),
                    ])
                  }
                />
                <Input
                  aria-label={`${t('erp.fields.phone')} ${index + 1}`}
                  value={row.phone}
                  onChange={(event) =>
                    form.set('contacts', [
                      ...values.contacts.slice(0, index),
                      { ...row, phone: event.target.value },
                      ...values.contacts.slice(index + 1),
                    ])
                  }
                />
                <Input
                  aria-label={`${t('erp.fields.email')} ${index + 1}`}
                  value={row.email}
                  onChange={(event) =>
                    form.set('contacts', [
                      ...values.contacts.slice(0, index),
                      { ...row, email: event.target.value },
                      ...values.contacts.slice(index + 1),
                    ])
                  }
                />
                <div className='flex items-center justify-between gap-2 sm:col-span-2'>
                  <CheckRow
                    label={t('suppliers.contact.setPrimary')}
                    checked={row.isPrimary}
                    onCheckedChange={(checked) =>
                      form.set('contacts', [
                        ...values.contacts.slice(0, index),
                        { ...row, isPrimary: checked },
                        ...values.contacts.slice(index + 1),
                      ])
                    }
                  />
                  <Button
                    type='button'
                    variant='ghost'
                    size='sm'
                    aria-label={`${t('suppliers.contact.remove')} ${index + 1}`}
                    onClick={() =>
                      form.set(
                        'contacts',
                        values.contacts.filter((entry) => entry.key !== row.key),
                      )
                    }
                  >
                    <Trash2Icon aria-hidden='true' />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
