import { useTranslation } from '@nocobase/i18n/client';
import { PlusIcon, Trash2Icon } from 'lucide-react';
import { useState, type ReactElement } from 'react';

import { ConfirmDialog } from '#components/erp/confirm';
import { ContactTable } from '#components/erp/contact-table';
import { DataError } from '#components/erp/data-error';
import { DictEmptyHint, DictSelect } from '#components/erp/dict-select';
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
import { FormSelect } from '#components/erp/form-select';
import { PersonSelect } from '#components/erp/person-select';
import { personSelectLabels } from '#components/erp/select-labels';
import { useDesktopAutofocus } from '../../hooks/use-desktop-autofocus.js';
import type { CustomerDictionaries } from './dictionaries.js';
import { customerOptions, replicaOptions } from './dictionaries.js';
import type { CustomerDetail } from './client.js';
import type { CustomerFormValues } from './model.js';
import {
  addressRowOf,
  contactRowOf,
  customFieldRowOf,
  nextRowKey,
  type AddressRow,
  type ContactRow,
} from './model.js';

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
  // 已有行（有服务端 id）先从表单移走，保存时按缺失行发 DELETE；移走前二次确认。
  const [removing, setRemoving] = useState<
    | { readonly kind: 'contact'; readonly row: ContactRow }
    | { readonly kind: 'address'; readonly row: AddressRow }
    | undefined
  >();
  const dropContact = (key: string): void => {
    form.set('contacts', values.contacts.filter((entry) => entry.key !== key));
  };
  const dropAddress = (key: string): void => {
    form.set('addresses', values.addresses.filter((entry) => entry.key !== key));
  };
  const { groups } = customerOptions(
    options,
    values.group,
    (key) => t(key),
  );
  const replica = options.replica;
  const dictOptions = (type: keyof typeof replica) =>
    replicaOptions(replica, type, (key) => t(key));
  const entityTypes = [
    { value: 'company', label: t('customers.entityType.company') },
    { value: 'person', label: t('customers.entityType.person') },
  ] as const;

  const text = (
    name: 'taxId' | 'registeredAddress' | 'phone' | 'email'
      | 'alias' | 'website' | 'legalPerson' | 'legacyAccount',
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
      <DataError error={options.error} onRetry={options.reload} />
      <section aria-label={t('customers.sections.basic')} className='flex flex-col gap-2'>
        <h3 className='text-sm font-medium'>{t('customers.sections.basic')}</h3>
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
        <FormField
          name='tradeType'
          label={t('customers.fields.tradeType')}
        >
          {(id, invalid) => (
            <DictSelect
              id={id}
              invalid={invalid}
              dictType='trade_type'
              value={values.tradeType}
              options={dictOptions('trade_type')}
              onChange={(next) => form.set('tradeType', next)}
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
        {text('alias', t('customers.fields.alias'))}
        {text('website', t('customers.fields.website'))}
      </FormGrid>
      </section>

      <section aria-label={t('customers.sections.category')} className='flex flex-col gap-2'>
        <h3 className='text-sm font-medium'>{t('customers.sections.category')}</h3>
        <FormGrid>
          <FormField name='sourceCode' label={t('customers.fields.sourceCode')}>
            {(id, invalid) => (
              <DictSelect id={id} invalid={invalid} dictType='customer_source'
                value={values.sourceCode}
                options={dictOptions('customer_source')}
                onChange={(next) => form.set('sourceCode', next)} />
            )}
          </FormField>
          <FormField name='levelCode' label={t('customers.fields.levelCode')}>
            {(id, invalid) => (
              <DictSelect id={id} invalid={invalid} dictType='customer_level'
                value={values.levelCode}
                options={dictOptions('customer_level')}
                onChange={(next) => form.set('levelCode', next)} />
            )}
          </FormField>
          <FormField name='sizeCode' label={t('customers.fields.sizeCode')}>
            {(id, invalid) => (
              <DictSelect id={id} invalid={invalid} dictType='company_scale'
                value={values.sizeCode}
                options={dictOptions('company_scale')}
                onChange={(next) => form.set('sizeCode', next)} />
            )}
          </FormField>
          <FormField name='tagCodes' label={t('customers.fields.tagCodes')}>
            {() =>
              replica.customer_tag.length === 0 ? (
                <DictEmptyHint dictType='customer_tag' />
              ) : (
                <div className='flex flex-wrap gap-3'>
                  {replica.customer_tag.map((entry) => (
                    <CheckRow
                      key={entry.code}
                      label={entry.name}
                      checked={values.tagCodes.includes(entry.code)}
                      onCheckedChange={(checked) =>
                        form.set('tagCodes', checked
                          ? [...values.tagCodes, entry.code]
                          : values.tagCodes.filter((code) => code !== entry.code))
                      }
                    />
                  ))}
                </div>
              )
            }
          </FormField>
        </FormGrid>
      </section>

      <section aria-label={t('customers.sections.domestic')} className='flex flex-col gap-2'>
        <h3 className='text-sm font-medium'>{t('customers.sections.domestic')}</h3>
        <FormGrid>
          {text('legalPerson', t('customers.fields.legalPerson'))}
          {/* RS-CUS-013：只记旧系统的外部账号标识，不对接、不校验、不联动。 */}
          {text('legacyAccount', t('customers.fields.legacyAccount'))}
        </FormGrid>
      </section>

      <FormGrid>
        <FormField name='group' label={t('customers.fields.group')}>
          {(id, invalid) => (
            <DictSelect
              id={id}
              invalid={invalid}
              dictType='customer_group'
              value={values.group}
              options={groups}
              onChange={(next) => form.set('group', next)}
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

      <section aria-label={t('customers.sections.followUp')} className='flex flex-col gap-2'>
        <h3 className='text-sm font-medium'>{t('customers.sections.followUp')}</h3>
        <FormGrid>
          <FormField name='followUpStatusCode' label={t('customers.fields.followUpStatusCode')}>
            {(id, invalid) => (
              <DictSelect id={id} invalid={invalid} dictType='follow_up_status'
                value={values.followUpStatusCode}
                options={dictOptions('follow_up_status')}
                onChange={(next) => form.set('followUpStatusCode', next)} />
            )}
          </FormField>
          <FormField
            name='salespersonUserId'
            label={t('customers.fields.salesperson')}
          >
            {(id) => (
              <PersonSelect
                id={id}
                value={values.salespersonUserId}
                onChange={(next) => form.set('salespersonUserId', next)}
                selected={customer?.salesperson ?? null}
                labels={personSelectLabels(t, t('customers.fields.salesperson'))}
              />
            )}
          </FormField>
        </FormGrid>
      </section>

      <section aria-label={t('customers.address.formTitle')} className='flex flex-col gap-2'>
        <div className='flex items-center justify-between gap-2'>
          <h3 className='text-sm font-medium'>{t('customers.address.formTitle')}</h3>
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
        {/* RS-CUS-018：交货地址下拉引用 delivery_address 字典；选中即填进详细地址行。 */}
        <FormField
          name='deliveryAddressCode'
          label={t('customers.address.fromDictionary')}
        >
          {(id) => (
            <DictSelect
              id={id}
              invalid={false}
              dictType='delivery_address'
              value={values.deliveryAddressCode}
              options={[
                { value: '', label: t('customers.form.noSelection') },
                ...options.deliveryAddresses.map((entry) => ({
                  value: entry.code,
                  label: entry.name,
                })),
              ]}
              onChange={(next) => {
                form.set('deliveryAddressCode', next);
                const entry = options.deliveryAddresses.find(
                  (candidate) => candidate.code === next,
                );
                if (entry === undefined || entry.name === '') return;
                const rows = [...values.addresses];
                if (rows.length === 0)
                  rows.push({
                    key: nextRowKey(),
                    address: entry.name,
                    isDefault: true,
                  });
                else rows[0] = { ...rows[0], address: entry.name };
                form.set('addresses', rows);
              }}
            />
          )}
        </FormField>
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
                    onClick={() => {
                      if (row.id === undefined) dropAddress(row.key);
                      else setRemoving({ kind: 'address', row });
                    }}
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

      <section aria-label={t('customers.sections.other')} className='flex flex-col gap-2'>
        <div className='flex items-center justify-between gap-2'>
          <h3 className='text-sm font-medium'>{t('customers.sections.other')}</h3>
          <Button type='button' size='sm' variant='outline'
            onClick={() => form.set('customFields',
              [...values.customFields, customFieldRowOf()])}>
            <PlusIcon aria-hidden='true' />
            {t('customers.customField.add')}
          </Button>
        </div>
        {form.errors.customFields ? (
          <p role='alert' className='text-sm text-destructive'>{form.errors.customFields}</p>
        ) : null}
        {values.customFields.map((row, index) => (
          <div key={row.key} className='flex items-end gap-2'>
            <label className='flex min-w-0 flex-1 flex-col gap-1'>
              <span className='text-xs text-muted-foreground'>
                {t('customers.customField.name')}
              </span>
              <Input
                aria-label={`${t('customers.customField.name')} ${index + 1}`}
                value={row.name}
                onChange={(event) => form.set('customFields', [
                  ...values.customFields.slice(0, index),
                  { ...row, name: event.target.value },
                  ...values.customFields.slice(index + 1),
                ])} />
            </label>
            <label className='flex min-w-0 flex-1 flex-col gap-1'>
              <span className='text-xs text-muted-foreground'>
                {t('customers.customField.value')}
              </span>
              <Input
                aria-label={`${t('customers.customField.value')} ${index + 1}`}
                value={row.value}
                onChange={(event) => form.set('customFields', [
                  ...values.customFields.slice(0, index),
                  { ...row, value: event.target.value },
                  ...values.customFields.slice(index + 1),
                ])} />
            </label>
            <Button type='button' variant='ghost' size='sm'
              aria-label={`${t('customers.customField.remove')} ${index + 1}`}
              onClick={() => form.set('customFields',
                values.customFields.filter((entry) => entry.key !== row.key))}>
              <Trash2Icon aria-hidden='true' />
            </Button>
          </div>
        ))}
        <div className='flex flex-col gap-2'>
          <span className='text-sm font-medium'>{t('customers.attachments')}</span>
          <DocFilesPanel
            files={customer?.files ?? []}
            ids={values.fileIds}
            onChange={(ids) => form.set('fileIds', [...ids])}
          />
        </div>
      </section>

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
          <ContactTable
            rows={values.contacts}
            errors={form.errors}
            onChange={(next) => form.set('contacts', next)}
            onRemove={(row, index) => {
              if (row.id === undefined) dropContact(row.key);
              else {
                setRemoving({
                  kind: 'contact',
                  row: values.contacts[index],
                });
              }
            }}
            socialMediaOptions={dictOptions('social_media_type')}
            decisionRoleOptions={dictOptions('decision_role')}
          />
        )}
      </section>

      <ConfirmDialog
        open={removing !== undefined}
        title={
          removing?.kind === 'contact'
            ? t('customers.contact.removeTitle', { name: removing.row.name })
            : removing?.kind === 'address'
              ? t('customers.address.removeTitle', { address: removing.row.address })
              : ''
        }
        description={
          removing?.kind === 'contact'
            ? t('customers.contact.removeDescription')
            : t('customers.address.removeDescription')
        }
        confirmLabel={
          removing?.kind === 'contact'
            ? t('customers.contact.remove')
            : t('customers.address.remove')
        }
        busy={false}
        onCancel={() => setRemoving(undefined)}
        onConfirm={() => {
          if (removing?.kind === 'contact') dropContact(removing.row.key);
          else if (removing?.kind === 'address') dropAddress(removing.row.key);
          setRemoving(undefined);
        }}
      />

   </div>
  );
}
