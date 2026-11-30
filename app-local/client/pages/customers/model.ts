import { ApiClientError } from '@nocobase/app-client';

import type { FieldErrors } from '#components/erp/form-dialog';
import { serverMessage, type Translate } from '#components/erp/messages';

import type {
  Address,
  AddressInput,
  Contact,
  ContactInput,
  CreateCustomerInput,
  CustomerDetail,
  UpdateCustomerInput,
} from './client.js';

/** 可填可不填的文本：空串服务端会拒，清空要传 null。 */
export const optional = (text: string): string | null => {
  const value = text.trim();
  return value ? value : null;
};

/** 小表里的一行：`key` 只用于 React 渲染，`id` 有值表示服务端已有这一行。 */
export interface ContactRow {
  readonly key: string;
  readonly id?: string;
  readonly name: string;
  readonly title: string;
  readonly phone: string;
  readonly email: string;
  readonly isPrimary: boolean;
}

export interface AddressRow {
  readonly key: string;
  readonly id?: string;
  readonly address: string;
  readonly isDefault: boolean;
}

export interface CustomerFormValues {
  readonly name: string;
  readonly entityType: 'company' | 'person';
  readonly taxId: string;
  readonly registeredAddress: string;
  readonly phone: string;
  readonly email: string;
  readonly group: string;
  readonly salespersonUserId: string;
  readonly note: string;
  readonly contacts: readonly ContactRow[];
  readonly addresses: readonly AddressRow[];
}

let rowSequence = 0;
/** 新行的本地键：不进请求体，只用来让增删行时 React 不串位。 */
export const nextRowKey = (): string => `row-${++rowSequence}`;

export const contactRowOf = (
  contact?: Pick<Contact, 'id' | 'name' | 'title' | 'phone' | 'email' | 'isPrimary'>,
): ContactRow => ({
  key: contact?.id ?? nextRowKey(),
  ...(contact?.id === undefined ? {} : { id: contact.id }),
  name: contact?.name ?? '',
  title: contact?.title ?? '',
  phone: contact?.phone ?? '',
  email: contact?.email ?? '',
  isPrimary: contact?.isPrimary ?? false,
});

export const addressRowOf = (
  address?: Pick<Address, 'id' | 'address' | 'isDefault'>,
): AddressRow => ({
  key: address?.id ?? nextRowKey(),
  ...(address?.id === undefined ? {} : { id: address.id }),
  address: address?.address ?? '',
  isDefault: address?.isDefault ?? false,
});

export const emptyCustomerForm = (): CustomerFormValues => ({
  name: '',
  entityType: 'company',
  taxId: '',
  registeredAddress: '',
  phone: '',
  email: '',
  group: '',
  salespersonUserId: '',
  note: '',
  contacts: [],
  addresses: [],
});

export const customerFormOf = (detail: CustomerDetail): CustomerFormValues => ({
  name: detail.entity.name,
  entityType:
    detail.entity.entityType === 'person' ? 'person' : 'company',
  taxId: detail.entity.unifiedCreditCode ?? '',
  registeredAddress: detail.entity.registeredAddress ?? '',
  phone: detail.entity.phone ?? '',
  email: detail.entity.email ?? '',
  group: detail.group ?? '',
  salespersonUserId: detail.salesperson?.userId ?? '',
  note: detail.note ?? '',
  contacts: detail.contacts.map((contact) => contactRowOf(contact)),
  addresses: detail.addresses.map((address) => addressRowOf(address)),
});

/** 名称必填；小表里的每一行都要有内容，空白行在保存前拦下来。 */
export function validateCustomer(
  values: CustomerFormValues,
  t: Translate,
): FieldErrors {
  const errors: Record<string, string | undefined> = {};
  if (!values.name.trim()) errors.name = t('erp.form.required');
  const contacts: Record<string, string> = {};
  for (const row of values.contacts) {
    if (!row.name.trim()) contacts[row.key] = t('erp.form.required');
  }
  if (Object.keys(contacts).length > 0)
    errors.contacts = t('customers.errors.contactRows');
  const addresses: Record<string, string> = {};
  for (const row of values.addresses) {
    if (!row.address.trim()) addresses[row.key] = t('erp.form.required');
  }
  if (Object.keys(addresses).length > 0)
    errors.addresses = t('customers.errors.addressRows');
  return errors;
}

export function createInputOf(values: CustomerFormValues): CreateCustomerInput {
  return {
    name: values.name.trim(),
    entityType: values.entityType,
    taxId: optional(values.taxId),
    address: optional(values.registeredAddress),
    phone: optional(values.phone),
    email: optional(values.email),
    group: optional(values.group),
    note: optional(values.note),
    salespersonUserId: optional(values.salespersonUserId),
  };
}

export function updateInputOf(
  values: CustomerFormValues,
  original: CustomerDetail,
): UpdateCustomerInput {
  const result: Record<string, unknown> = { name: values.name.trim() };
  const text = (key: string, value: string, stored: unknown): void => {
    const next = optional(value);
    if (next !== null || stored !== null && stored !== undefined)
      result[key] = next;
  };
  text('taxId', values.taxId, original.entity.unifiedCreditCode);
  text('address', values.registeredAddress, original.entity.registeredAddress);
  text('phone', values.phone, original.entity.phone);
  text('email', values.email, original.entity.email);
  text('group', values.group, original.group);
  text('note', values.note, original.note);
  text('salespersonUserId', values.salespersonUserId, original.salesperson);
  return result;
}

export const contactInputOf = (row: ContactRow): ContactInput => ({
  name: row.name.trim(),
  title: optional(row.title),
  phone: optional(row.phone),
  email: optional(row.email),
  isPrimary: row.isPrimary,
});

export const addressInputOf = (row: AddressRow): AddressInput => ({
  address: row.address.trim(),
  isDefault: row.isDefault,
});

/** 服务端的规则码落到哪一项下面；提示用服务端翻好的那句话。 */
export function customerFieldErrors(error: unknown): FieldErrors {
  if (!(error instanceof ApiClientError)) return {};
  switch (error.reason) {
    case 'CUSTOMER_INVALID_NAME':
      return { name: serverMessage(error) };
    case 'CUSTOMER_DICT_CODE_INVALID':
      return { group: serverMessage(error) };
    case 'CUSTOMER_PERSON_INVALID':
      return { salespersonUserId: serverMessage(error) };
    default:
      return {};
  }
}

/**
 * 逐条写小表时的部分失败：留在表单上，把没存上的行号说清楚。
 * 用带本地化文案的 ApiClientError，走 FormDialog 的统一错误出口，不把英文原话端给用户。
 */
export function partialSaveError(rows: readonly string[], t: Translate): unknown {
  const message = t('customers.errors.partialSave', {
    rows: rows.join('、'),
  });
  return new ApiClientError(message, {
    status: 422,
    payload: { error: { localizedMessage: { message } } },
    method: 'POST',
    url: 'customers',
  });
}
