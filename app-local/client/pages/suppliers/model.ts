import { ApiClientError } from '@nocobase/app-client';

import type { FieldErrors } from '#components/erp/form-dialog';
import { serverMessage, type Translate } from '#components/erp/messages';

import type {
  Contact,
  ContactInput,
  CreateSupplierInput,
  CustomField,
  SupplierDetail,
  UpdateSupplierInput,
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

/** 自定义字段只存名称值对（R071-03 不做通用引擎，至多 10 组）。 */
export interface CustomFieldRow {
  readonly key: string;
  readonly name: string;
  readonly value: string;
}

export interface SupplierFormValues {
  readonly name: string;
  readonly entityType: 'company' | 'person';
  readonly taxId: string;
  readonly registeredAddress: string;
  readonly phone: string;
  readonly email: string;
  readonly group: string;
  readonly buyerUserId: string;
  readonly payeeAccountNo: string;
  readonly payeeBankName: string;
  readonly payeeBankCode: string;
  readonly note: string;
  readonly status: 'active' | 'inactive';
  // 复刻补齐（第三批，R-015）：法人姓名、自定义字段与附件整组 id。
  readonly legalPerson: string;
  /** RS-PUR-012：绑定百卓账号的外部标识，纯文本记录，不校验、不联动。 */
  readonly legacyAccount: string;
  readonly customFields: readonly CustomFieldRow[];
  readonly fileIds: readonly string[];
  readonly contacts: readonly ContactRow[];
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

export const emptySupplierForm = (): SupplierFormValues => ({
  name: '',
  entityType: 'company',
  taxId: '',
  registeredAddress: '',
  phone: '',
  email: '',
  group: '',
  buyerUserId: '',
  payeeAccountNo: '',
  payeeBankName: '',
  payeeBankCode: '',
  note: '',
  status: 'active',
  legalPerson: '',
  legacyAccount: '',
  customFields: [],
  fileIds: [],
  contacts: [],
});

export const supplierFormOf = (detail: SupplierDetail): SupplierFormValues => ({
  name: detail.entity.name,
  entityType: detail.entity.entityType === 'person' ? 'person' : 'company',
  taxId: detail.entity.unifiedCreditCode ?? '',
  registeredAddress: detail.entity.registeredAddress ?? '',
  phone: detail.entity.phone ?? '',
  email: detail.entity.email ?? '',
  group: detail.group ?? '',
  buyerUserId: detail.buyer?.userId ?? '',
  payeeAccountNo: detail.payeeAccountNo ?? '',
  payeeBankName: detail.payeeBankName ?? '',
  payeeBankCode: detail.payeeBankCode ?? '',
  note: detail.note ?? '',
  status: detail.status,
  legalPerson: detail.legalPerson ?? '',
  legacyAccount: detail.legacyAccount ?? '',
  customFields: (detail.customFields ?? []).map((field) => customFieldRowOf(field)),
  fileIds: (detail.files ?? []).map((file) => file.id),
  contacts: detail.contacts.map((contact) => contactRowOf(contact)),
});

/** 名称必填；小表里的每一行都要有内容，空白行在保存前拦下来。 */
export function validateSupplier(
  values: SupplierFormValues,
  t: Translate,
): FieldErrors {
  const errors: Record<string, string | undefined> = {};
  if (!values.name.trim()) errors.name = t('erp.form.required');
  if (values.customFields.length > 10)
    errors.customFields = t('suppliers.errors.customFieldsTooMany');
  const custom: Record<string, string> = {};
  for (const row of values.customFields) {
    if (!row.name.trim()) custom[row.key] = t('erp.form.required');
  }
  if (Object.keys(custom).length > 0)
    errors.customFields = t('suppliers.errors.customFieldRows');
  const contacts: Record<string, string> = {};
  for (const row of values.contacts) {
    if (!row.name.trim()) {
      contacts[`contacts.${row.key}.name`] = t('erp.form.required');
    }
  }
  if (Object.keys(contacts).length > 0) {
    errors.contacts = t('suppliers.errors.contactRows');
    Object.assign(errors, contacts);
  }
  return errors;
}

export function createInputOf(values: SupplierFormValues): CreateSupplierInput {
  return {
    name: values.name.trim(),
    entityType: values.entityType,
    taxId: optional(values.taxId),
    address: optional(values.registeredAddress),
    phone: optional(values.phone),
    email: optional(values.email),
    group: optional(values.group),
    note: optional(values.note),
    buyerUserId: optional(values.buyerUserId),
    payeeAccountNo: optional(values.payeeAccountNo),
    payeeBankName: optional(values.payeeBankName),
    payeeBankCode: optional(values.payeeBankCode),
    legalPerson: optional(values.legalPerson),
    legacyAccount: optional(values.legacyAccount),
    customFields: values.customFields.length > 0
      ? values.customFields.map((row) => ({ name: row.name.trim(), value: row.value }))
      : null,
    fileIds: [...values.fileIds],
  };
}

export function updateInputOf(
  values: SupplierFormValues,
  original: SupplierDetail,
): UpdateSupplierInput {
  const result: Record<string, unknown> = {
    name: values.name.trim(),
    status: values.status,
  };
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
  text('buyerUserId', values.buyerUserId, original.buyer);
  text('payeeAccountNo', values.payeeAccountNo, original.payeeAccountNo);
  text('payeeBankName', values.payeeBankName, original.payeeBankName);
  text('payeeBankCode', values.payeeBankCode, original.payeeBankCode);
  text('legalPerson', values.legalPerson, original.legalPerson);
  text('legacyAccount', values.legacyAccount, original.legacyAccount);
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

/** 服务端的规则码落到哪一项下面；提示用服务端翻好的那句话。 */
export function supplierFieldErrors(error: unknown): FieldErrors {
  if (!(error instanceof ApiClientError)) return {};
  switch (error.reason) {
    case 'SUPPLIER_INVALID_NAME':
      return { name: serverMessage(error) };
    case 'SUPPLIER_DICT_CODE_INVALID':
      return { group: serverMessage(error) };
    case 'SUPPLIER_PERSON_INVALID':
      return { buyerUserId: serverMessage(error) };
    case 'SUPPLIER_CUSTOM_FIELDS_TOO_MANY':
    case 'SUPPLIER_CUSTOM_FIELD_INVALID':
    case 'SUPPLIER_FILE_INVALID':
      return { customFields: serverMessage(error) };
    default:
      return {};
  }
}

/**
 * 逐条写小表时的部分失败：留在表单上，把没存上的行号说清楚。
 * 用带本地化文案的 ApiClientError，走 FormDialog 的统一错误出口，不把英文原话端给用户。
 */
export function partialSaveError(rows: readonly string[], t: Translate): unknown {
  const message = t('suppliers.errors.partialSave', {
    rows: rows.join('、'),
  });
  return new ApiClientError(message, {
    status: 422,
    payload: { error: { localizedMessage: { message } } },
    method: 'POST',
    url: 'suppliers',
  });
}
