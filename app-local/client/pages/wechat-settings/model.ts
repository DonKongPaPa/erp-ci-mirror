import { ApiClientError } from '@nocobase/app-client';

import type { FieldErrors } from '#components/erp/form-dialog';
import type { Translate } from '#components/erp/messages';

import type { WechatGroup, WechatGroupStatus } from './client.js';

export interface WechatGroupFormValues {
  readonly groupExternalId: string;
  readonly customerName: string;
  readonly note: string;
}

export const EMPTY_WECHAT_GROUP_FORM: WechatGroupFormValues = {
  groupExternalId: '',
  customerName: '',
  note: '',
};

export function editFormOf(group: WechatGroup): WechatGroupFormValues {
  return {
    groupExternalId: group.groupExternalId,
    customerName: group.customerName,
    note: group.note ?? '',
  };
}

export function validateWechatGroupForm(
  values: WechatGroupFormValues,
  t: Translate,
  mode: 'new' | 'edit',
): FieldErrors {
  const errors: Record<string, string | undefined> = {};
  if (mode === 'new' && values.groupExternalId.trim() === '') {
    errors.groupExternalId = t('wechatSettings.form.groupExternalIdRequired');
  } else if (mode === 'new' && values.groupExternalId.trim().length > 128) {
    errors.groupExternalId = t('wechatSettings.form.tooLong');
  }
  const customerName = values.customerName.trim();
  if (customerName === '') {
    errors.customerName = t('wechatSettings.form.customerNameRequired');
  } else if (customerName.length > 128) {
    errors.customerName = t('wechatSettings.form.tooLong');
  }
  if (values.note.trim().length > 2000) {
    errors.note = t('wechatSettings.form.tooLong');
  }
  return errors;
}

export function createInputOf(values: WechatGroupFormValues) {
  return {
    groupExternalId: values.groupExternalId.trim(),
    customerName: values.customerName.trim(),
    note: values.note.trim() === '' ? null : values.note.trim(),
  };
}

export function updateInputOf(values: WechatGroupFormValues) {
  return {
    customerName: values.customerName.trim(),
    note: values.note.trim() === '' ? null : values.note.trim(),
  };
}

/** 重复群 id 标在群 id 字段上；其余错误走表单顶部的统一提示。 */
export function wechatGroupFieldErrors(
  error: unknown,
  t: Translate,
): FieldErrors | undefined {
  if (
    error instanceof ApiClientError &&
    error.reason === 'WECHAT_GROUP_DUPLICATE'
  ) {
    return { groupExternalId: t('wechatSettings.errors.duplicate') };
  }
  return undefined;
}

export function statusLabel(status: WechatGroupStatus, t: Translate): string {
  return t(`wechatSettings.status.${status}`);
}
