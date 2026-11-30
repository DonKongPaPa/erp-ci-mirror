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

import { FormSelect } from '../items/form-parts.js';
import { useDesktopAutofocus } from '../../hooks/use-desktop-autofocus.js';
import type { CustomerDictionaries } from './dictionaries.js';
import { customerOptions } from './dictionaries.js';
import type { CustomerDetail } from './client.js';
import type { CustomerFormValues } from './model.js';
import { addressRowOf, contactRowOf } from './model.js';

/**
 * 客户表单字段，新建与编辑共用。实体信息与档案字段来自两个地方：名称、税号、地址、
 * 电话、邮箱在往来实体上，编码、分组、销售员、备注在客户档案上。
 *
 * 联系人与交货地址是客户档案自己的两张小表：可增行、删行。创建端点不收嵌套行，
 * 由 new/edit 页先建档案再逐条写；哪一行没存上会留在页面上说明（不静默丢）。
 */
export function CustomerFields({
  form,
  customer,
  options,
}: {
  readonly form: FormApi<CustomerFormValues>;
  /** 传了就是编辑：编码只读，来自服务端回包。 */
  readonly customer?: CustomerDetail;
  readonly options: CustomerDictionaries;
}): ReactElement {
  const { t } = useTranslation();
  const firstInputRef = useDesktopAutofocus();
  const values = form.values;
  const { groups, people } = customerOptions(
    options,
    values.group,
    (key) => t(key),
  );
  const entityTypes = [
    { value: 'company', label: t('customers.entityType.company') },
    { value: 'person', label: t('customers.entityType.person') },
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
        <FormField name='entityType' label={t('customers.fields.entityType')}>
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
        {customer ? (
          <ReadonlyField label={t('erp.fields.code')} value={customer.code} />
        ) : (
          <div />
        )}
        {text('taxId', t('erp.fields.taxId'))}
        {text('phone', t('erp.fields.phone'))}
        {text('email', t('erp.fields.email'))}
        {text('registeredAddress', t('erp.fields.address'))}
      </FormGrid>

      <FormGrid>
        <FormField name='group' label={t('customers.fields.group')}>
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
        <FormField
          name='salespersonUserId'
          label={t('customers.fields.salesperson')}
        >
          {(id, invalid) => (
            <FormSelect
              id={id}
              invalid={invalid}
              value={values.salespersonUserId}
              options={people}
              onChange={(next) => form.set('salespersonUserId', next)}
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

      <section aria-label={t('customers.contacts')} className='flex flex-col gap-2'>
        <div className='flex items-center justify-between gap-2'>
          <h3 className='text-sm font-medium'>{t('customers.contacts')}</h3>
          <Button
            type='button'
            size='sm'
            variant='outline'
            onClick={() =>
              form.set('contacts', [...values.contacts, contactRowOf()])
            }
          >
            <PlusIcon aria-hidden='true' />
            {t('customers.contact.add')}
          </Button>
        </div>
        {form.errors.contacts ? (
          <p role='alert' className='text-sm text-destructive'>
            {form.errors.contacts}
          </p>
        ) : null}
        {values.contacts.length === 0 ? (
          <p className='text-sm text-muted-foreground'>
            {t('customers.contact.empty')}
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
                  aria-label={`${t('customers.contact.title')} ${index + 1}`}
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
                    label={t('customers.contact.setPrimary')}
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
                    aria-label={`${t('customers.contact.remove')} ${index + 1}`}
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

      <section aria-label={t('customers.address.title')} className='flex flex-col gap-2'>
        <div className='flex items-center justify-between gap-2'>
          <h3 className='text-sm font-medium'>{t('customers.address.title')}</h3>
          <Button
            type='button'
            size='sm'
            variant='outline'
            onClick={() =>
              form.set('addresses', [...values.addresses, addressRowOf()])
            }
          >
            <PlusIcon aria-hidden='true' />
            {t('customers.address.add')}
          </Button>
        </div>
        {form.errors.addresses ? (
          <p role='alert' className='text-sm text-destructive'>
            {form.errors.addresses}
          </p>
        ) : null}
        {values.addresses.length === 0 ? (
          <p className='text-sm text-muted-foreground'>
            {t('customers.address.empty')}
          </p>
        ) : (
          <div className='flex flex-col gap-3'>
            {values.addresses.map((row, index) => (
              <div
                key={row.key}
                className='flex flex-col gap-2 rounded-lg border p-3'
              >
                <div className='flex items-end gap-2'>
                  <Input
                    className='min-w-0 flex-1'
                    aria-label={`${t('customers.address.address')} ${index + 1}`}
                    value={row.address}
                    onChange={(event) =>
                      form.set('addresses', [
                        ...values.addresses.slice(0, index),
                        { ...row, address: event.target.value },
                        ...values.addresses.slice(index + 1),
                      ])
                    }
                  />
                  <Button
                    type='button'
                    variant='ghost'
                    size='sm'
                    aria-label={`${t('customers.address.remove')} ${index + 1}`}
                    onClick={() =>
                      form.set(
                        'addresses',
                        values.addresses.filter(
                          (entry) => entry.key !== row.key,
                        ),
                      )
                    }
                  >
                    <Trash2Icon aria-hidden='true' />
                  </Button>
                </div>
                <CheckRow
                  label={t('customers.address.setDefault')}
                  checked={row.isDefault}
                  onCheckedChange={(checked) =>
                    form.set('addresses', [
                      ...values.addresses.slice(0, index),
                      { ...row, isDefault: checked },
                      ...values.addresses.slice(index + 1),
                    ])
                  }
                />
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
