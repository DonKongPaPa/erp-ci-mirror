import { ApiClientError } from '@nocobase/app-client';

import type { FieldErrors } from '#components/erp/form-dialog';
import { serverMessage, type Translate } from '#components/erp/messages';

import type {
  Address,
  AddressInput,
  Contact,
  ContactInput,
  CreateCustomerInput,
  CustomField,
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
  readonly socialMediaType: string;
  readonly socialAccount: string;
  readonly department: string;
  readonly decisionRole: string;
}

/** 自定义字段只存名称值对（R071-03 不做通用引擎）。 */
export interface CustomFieldRow {
  readonly key: string;
  readonly name: string;
  readonly value: string;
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
  readonly tradeType: string;
  readonly alias: string;
  readonly website: string;
  readonly sourceCode: string;
  readonly levelCode: string;
  readonly sizeCode: string;
  readonly tagCodes: readonly string[];
  readonly legalPerson: string;
  readonly followUpStatusCode: string;
  /** RS-CUS-013：旧系统绑定百卓账号的纯文本标识，不校验、不联动。 */
  readonly legacyAccount: string;
  /** RS-CUS-018：交货地址下拉选中的字典码；只作界面态，选中即写进地址行。 */
  readonly deliveryAddressCode: string;
  readonly customFields: readonly CustomFieldRow[];
  readonly fileIds: readonly string[];
  readonly contacts: readonly ContactRow[];
  readonly addresses: readonly AddressRow[];
}

let rowSequence = 0;
/** 新行的本地键：不进请求体，只用来让增删行时 React 不串位。 */
export const nextRowKey = (): string => `row-${++rowSequence}`;

export const contactRowOf = (
  contact?: Pick<Contact, 'id' | 'name' | 'title' | 'phone' | 'email' | 'isPrimary'
    | 'socialMediaType' | 'socialAccount' | 'department' | 'decisionRole'>,
): ContactRow => ({
  key: contact?.id ?? nextRowKey(),
  ...(contact?.id === undefined ? {} : { id: contact.id }),
  name: contact?.name ?? '',
  title: contact?.title ?? '',
  phone: contact?.phone ?? '',
  email: contact?.email ?? '',
  isPrimary: contact?.isPrimary ?? false,
  socialMediaType: contact?.socialMediaType ?? '',
  socialAccount: contact?.socialAccount ?? '',
  department: contact?.department ?? '',
  decisionRole: contact?.decisionRole ?? '',
});

export const customFieldRowOf = (field?: CustomField): CustomFieldRow => ({
  key: nextRowKey(),
  name: field?.name ?? '',
  value: field?.value ?? '',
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
  tradeType: '',
  alias: '',
  website: '',
  sourceCode: '',
  levelCode: '',
  sizeCode: '',
  tagCodes: [],
  legalPerson: '',
  followUpStatusCode: '',
  legacyAccount: '',
  deliveryAddressCode: '',
  customFields: [],
  fileIds: [],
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
  tradeType: detail.tradeType ?? '',
  alias: detail.alias ?? '',
  website: detail.website ?? '',
  sourceCode: detail.sourceCode ?? '',
  levelCode: detail.levelCode ?? '',
  sizeCode: detail.sizeCode ?? '',
  tagCodes: detail.tagCodes ?? [],
  legalPerson: detail.legalPerson ?? '',
  followUpStatusCode: detail.followUpStatusCode ?? '',
  legacyAccount: detail.legacyAccount ?? '',
  deliveryAddressCode: '',
  customFields: (detail.customFields ?? []).map((field) => customFieldRowOf(field)),
  fileIds: (detail.files ?? []).map((file) => file.id),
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
  if (values.customFields.length > 10)
    errors.customFields = t('customers.errors.customFieldsTooMany');
  const custom: Record<string, string> = {};
  for (const row of values.customFields) {
    if (!row.name.trim()) custom[row.key] = t('erp.form.required');
  }
  if (Object.keys(custom).length > 0) errors.customFields = t('customers.errors.customFieldRows');
  const contacts: Record<string, string> = {};
  for (const row of values.contacts) {
    if (!row.name.trim()) {
      contacts[`contacts.${row.key}.name`] = t('erp.form.required');
    }
  }
  if (Object.keys(contacts).length > 0) {
    errors.contacts = t('customers.errors.contactRows');
    Object.assign(errors, contacts);
  }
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
    tradeType: optional(values.tradeType),
    alias: optional(values.alias),
    website: optional(values.website),
    sourceCode: optional(values.sourceCode),
    levelCode: optional(values.levelCode),
    sizeCode: optional(values.sizeCode),
    tagCodes: values.tagCodes.length > 0 ? [...values.tagCodes] : null,
    legalPerson: optional(values.legalPerson),
    followUpStatusCode: optional(values.followUpStatusCode),
    legacyAccount: optional(values.legacyAccount),
    customFields: values.customFields.length > 0
      ? values.customFields.map((row) => ({ name: row.name.trim(), value: row.value }))
      : null,
    fileIds: [...values.fileIds],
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
  for (const key of ['tradeType', 'alias', 'website', 'sourceCode', 'levelCode',
    'sizeCode', 'legalPerson', 'followUpStatusCode', 'legacyAccount'] as const) {
    text(key, values[key], original[key]);
  }
  if (values.tagCodes.length > 0 || (original.tagCodes?.length ?? 0) > 0)
    result.tagCodes = values.tagCodes.length > 0 ? [...values.tagCodes] : null;
  if (values.customFields.length > 0 || (original.customFields?.length ?? 0) > 0)
    result.customFields = values.customFields.length > 0
      ? values.customFields.map((row) => ({ name: row.name.trim(), value: row.value }))
      : null;
  // 附件整组提交：表单里保留的 id 与上传得到的 id 一起发；空数组表示清空。
  result.fileIds = [...values.fileIds];
  return result;
}

export const contactInputOf = (row: ContactRow): ContactInput => ({
  name: row.name.trim(),
  title: optional(row.title),
  phone: optional(row.phone),
  email: optional(row.email),
  isPrimary: row.isPrimary,
  socialMediaType: optional(row.socialMediaType),
  socialAccount: optional(row.socialAccount),
  department: optional(row.department),
  decisionRole: optional(row.decisionRole),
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
