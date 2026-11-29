import { ApiClientError } from '@nocobase/app-client';

import type { FieldErrors } from '#components/erp/form-dialog';
import type { Translate } from '#components/erp/messages';

import type { SettingsRow } from './client.js';
import {
  MES_OPERATION_LIMITS,
  MES_OPERATION_SWITCHES,
  type MesCrudKind,
} from './page-id.js';

/** 表单一律用字符串存输入，提交时才转成数字；空串表示没填，服务端列可空。 */
export interface MesFormValues {
  readonly code: string;
  readonly name: string;
  readonly managerUserId: string;
  readonly workerCount: string;
  readonly defaultWorkCenterId: string;
  readonly sortOrder: string;
  readonly unitHourlyCapacity: string;
  readonly displayStatus: string;
  readonly productId: string;
  readonly equipmentRequired: boolean;
  readonly handoverConfirm: boolean;
  readonly inspectionFree: boolean;
  readonly autoComplete: boolean;
  readonly currentReportLimit: string;
  readonly previousReportLimit: string;
  readonly active: boolean;
}

export const EMPTY_MES_FORM: MesFormValues = {
  code: '',
  name: '',
  managerUserId: '',
  workerCount: '',
  defaultWorkCenterId: '',
  sortOrder: '',
  unitHourlyCapacity: '',
  displayStatus: 'active',
  productId: '',
  equipmentRequired: false,
  handoverConfirm: false,
  inspectionFree: false,
  autoComplete: false,
  currentReportLimit: '',
  previousReportLimit: '',
  active: true,
};

const text = (value: unknown): string =>
  typeof value === 'string' ? value : '';
const numberText = (value: unknown): string =>
  typeof value === 'number' ? String(value) : '';
const bool = (value: unknown): boolean => value === true;
const nullable = (value: string): string | null =>
  value === '' ? null : value;
const numeric = (value: string): number | null =>
  value === '' ? null : Number(value);

export function mesFormOf(row: SettingsRow): MesFormValues {
  return {
    ...EMPTY_MES_FORM,
    code: text(row.code ?? row.docNo),
    name: row.name,
    managerUserId: text(row.managerUserId),
    workerCount: numberText(row.workerCount),
    defaultWorkCenterId: text(row.defaultWorkCenterId),
    sortOrder: numberText(row.sortOrder),
    unitHourlyCapacity: numberText(row.unitHourlyCapacity),
    displayStatus: text(row.displayStatus),
    productId: text(row.productId),
    equipmentRequired: bool(row.equipmentRequired),
    handoverConfirm: bool(row.handoverConfirm),
    inspectionFree: bool(row.inspectionFree),
    autoComplete: bool(row.autoComplete),
    currentReportLimit: text(row.currentReportLimit),
    previousReportLimit: text(row.previousReportLimit),
    active: row.active !== false,
  };
}

/** 只放服务端 CreateMesBody 认识的键；新建时四个开关为 false 就不带，留成库里的 null。 */
export function mesCreateInput(
  kind: MesCrudKind,
  values: MesFormValues,
): Record<string, unknown> {
  const base: Record<string, unknown> = { name: values.name.trim() };
  if (kind === 'workCenters' || kind === 'operations')
    base.code = values.code.trim();
  if (kind === 'workCenters') {
    if (values.managerUserId) base.managerUserId = values.managerUserId;
    if (values.workerCount !== '')
      base.workerCount = Number(values.workerCount);
  }
  if (kind === 'operations') {
    if (values.defaultWorkCenterId)
      base.defaultWorkCenterId = values.defaultWorkCenterId;
    if (values.sortOrder !== '') base.sortOrder = Number(values.sortOrder);
    if (values.unitHourlyCapacity !== '')
      base.unitHourlyCapacity = Number(values.unitHourlyCapacity);
    if (values.displayStatus && values.displayStatus !== 'active')
      base.displayStatus = values.displayStatus;
    for (const key of MES_OPERATION_SWITCHES) {
      if (values[key]) base[key] = true;
    }
    for (const key of MES_OPERATION_LIMITS) {
      if (values[key] !== '') base[key] = values[key];
    }
  }
  if (kind === 'processRoutes') base.productId = values.productId;
  return base;
}

/** PATCH 只带各表的可改列；code / docNo 永不出现，停用走 active。 */
export function mesUpdateInput(
  kind: MesCrudKind,
  values: MesFormValues,
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    name: values.name.trim(),
    active: values.active,
  };
  if (kind === 'workCenters') {
    base.managerUserId = nullable(values.managerUserId);
    base.workerCount = numeric(values.workerCount);
  }
  if (kind === 'operations') {
    base.defaultWorkCenterId = nullable(values.defaultWorkCenterId);
    base.sortOrder = Number(values.sortOrder || 0);
    base.unitHourlyCapacity = numeric(values.unitHourlyCapacity);
    for (const key of MES_OPERATION_SWITCHES) base[key] = values[key];
    for (const key of MES_OPERATION_LIMITS) base[key] = nullable(values[key]);
    base.displayStatus = values.displayStatus;
  }
  if (kind === 'processRoutes') base.productId = values.productId;
  return base;
}

export function validateMesForm(
  kind: MesCrudKind,
  values: MesFormValues,
  editing: boolean,
  t: Translate,
): FieldErrors {
  const errors: Record<string, string | undefined> = {};
  if (!values.name.trim()) errors.name = t('erp.form.required');
  if (
    !editing &&
    (kind === 'workCenters' || kind === 'operations') &&
    !values.code.trim()
  )
    errors.code = t('erp.form.required');
  if (!editing && kind === 'processRoutes' && !values.productId)
    errors.productId = t('erp.form.required');
  return errors;
}

/** 停用被引用的工序会回 422 MES_SETTING_IN_USE；把英文规则码换成本地化的一句话。 */
export function mesWriteError(error: unknown, t: Translate): unknown {
  if (
    error instanceof ApiClientError &&
    error.reason === 'MES_SETTING_IN_USE'
  ) {
    const message = t('mesSettings.errors.inUse');
    return new ApiClientError(message, {
      status: error.status,
      payload: { error: { localizedMessage: { message } } },
      reason: error.reason,
      method: error.method,
      url: error.url,
    });
  }
  return error;
}

export interface PriceFormValues {
  readonly itemId: string;
  readonly operationId: string;
  readonly unitPrice: string;
  readonly note: string;
}

export const EMPTY_PRICE_FORM: PriceFormValues = {
  itemId: '',
  operationId: '',
  unitPrice: '',
  note: '',
};

export function priceInput(values: PriceFormValues): Record<string, unknown> {
  return {
    itemId: values.itemId.trim(),
    operationId: values.operationId.trim(),
    unitPrice: values.unitPrice === '' ? null : Number(values.unitPrice),
    note: values.note === '' ? null : values.note,
  };
}

export function validatePrice(
  values: PriceFormValues,
  t: Translate,
): FieldErrors {
  const errors: Record<string, string | undefined> = {};
  if (!values.itemId.trim()) errors.itemId = t('erp.form.required');
  if (!values.operationId.trim()) errors.operationId = t('erp.form.required');
  if (values.unitPrice !== '' && !Number.isFinite(Number(values.unitPrice)))
    errors.unitPrice = t('erp.errors.invalid');
  else if (values.unitPrice !== '' && Number(values.unitPrice) < 0)
    errors.unitPrice = t('mesSettings.errors.priceInvalid');
  return errors;
}
