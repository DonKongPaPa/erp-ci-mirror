import type { CustomerConfirmationInput } from './client.js';

/** R-134：客户确认的固定方式码；界面只按码取词条，不显示码。 */
export const CONFIRM_METHODS = [
  'wechat', 'phone', 'email', 'written', 'in_person', 'other',
] as const;
export type ConfirmMethod = (typeof CONFIRM_METHODS)[number];
export const NOT_CONFIRMED_CHOICE = 'not_confirmed' as const;
export type ConfirmChoice = ConfirmMethod | typeof NOT_CONFIRMED_CHOICE;

export interface DateTimeParts {
  readonly date: string;
  readonly time: string;
}

const pad = (value: number): string => String(value).padStart(2, '0');

/** 已知方式码 → 界面词条；未知码不直接显示码。 */
export function confirmMethodLabel(
  t: (key: string) => string,
  method: string | null | undefined,
): string | undefined {
  if (method === null || method === undefined || method === '') return undefined;
  if ((CONFIRM_METHODS as readonly string[]).includes(method)) {
    return t(`salesOrders.customerConfirm.methods.${method}`);
  }
  return t('salesOrders.customerConfirm.methods.other');
}

export function confirmMethodOf(method: string | null | undefined): ConfirmMethod | '' {
  return method !== null && method !== undefined &&
    (CONFIRM_METHODS as readonly string[]).includes(method)
    ? method as ConfirmMethod
    : '';
}

/** 本机时区的「YYYY-MM-DD」「HH:mm」，用于对话框默认当前时刻。 */
export function nowDateTimeParts(now: Date = new Date()): DateTimeParts {
  return {
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    time: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
  };
}

/** ISO 时间串 → 本机时区的日期与时分；坏了给空串。 */
export function dateTimePartsOf(iso: string | null | undefined): DateTimeParts {
  if (iso === null || iso === undefined || iso === '') return { date: '', time: '' };
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return { date: '', time: '' };
  return nowDateTimeParts(date);
}

/** 本机的日期 + 时分 → 带时区的 ISO 时间串；不合法的日期或时间返回 undefined。 */
export function isoOfLocalParts(date: string, time: string): string | undefined {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(date.trim());
  const clock = /^(\d{1,2}):(\d{1,2})$/u.exec(time.trim());
  if (!day || !clock) return undefined;
  const year = Number(day[1]);
  const month = Number(day[2]);
  const dayOfMonth = Number(day[3]);
  const hour = Number(clock[1]);
  const minute = Number(clock[2]);
  if (month < 1 || month > 12 || dayOfMonth < 1 || dayOfMonth > 31) return undefined;
  if (hour > 23 || minute > 59) return undefined;
  const value = new Date(year, month - 1, dayOfMonth, hour, minute, 0, 0);
  if (
    value.getFullYear() !== year ||
    value.getMonth() !== month - 1 ||
    value.getDate() !== dayOfMonth
  ) {
    return undefined;
  }
  return value.toISOString();
}

/**
 * 表单状态 → 端点入参。选「还没确认，先提交」返回 undefined（不带 customerConfirmation）；
 * 时间不合法时也返回 undefined，调用方要先做校验。
 */
export function confirmationInputOf(
  choice: ConfirmChoice,
  date: string,
  time: string,
  note: string,
  fileIds: readonly string[],
): CustomerConfirmationInput | undefined {
  if (choice === NOT_CONFIRMED_CHOICE) return undefined;
  const confirmedAt = isoOfLocalParts(date, time);
  if (confirmedAt === undefined) return undefined;
  const trimmed = note.trim();
  return {
    method: choice,
    confirmedAt,
    note: trimmed === '' ? null : trimmed,
    fileIds: [...fileIds],
  };
}
