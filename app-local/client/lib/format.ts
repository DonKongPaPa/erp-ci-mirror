/**
 * 全站显示格式的唯一出口。日期一律按应用固定时区渲染，不再跟着浏览器的本地时区走 ——
 * 同一条单据在上海和 UTC 的机器上必须显示成同一个时刻。
 *
 * 金额、数量、工时、百分比的接口先在这里就位，但本片只统一日期：各处调用点仍用原来的
 * 实现，业务精度（小数位、是否带币符）留到后续片逐处迁移，避免一次改动改变数值含义。
 */

import { APP_TIME_ZONE } from '../config/app.js';

type DateValue = string | number | Date | null | undefined;

function parsed(value: DateValue): Date | undefined {
  if (value === null || value === undefined) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function fallback(value: DateValue): string {
  return typeof value === 'string' ? value : '-';
}

/** 紧凑时间点：带年份的「年-月-日 时:分」，替代旧的「月/日 时:分」。 */
export function dateText(value: DateValue, locale: string): string {
  const date = parsed(value);
  if (!date) return fallback(value);
  return new Intl.DateTimeFormat(locale, {
    timeZone: APP_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/** 完整时间点：带年份的本地化日期 + 时分，用于单据状态栏等。 */
export function dateTimeText(value: DateValue, locale: string): string {
  const date = parsed(value);
  if (!date) return fallback(value);
  return new Intl.DateTimeFormat(locale, {
    timeZone: APP_TIME_ZONE,
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

/** 到秒的时间点：固定 Asia/Shanghai，``YYYY-MM-DD HH:mm:ss``，不随界面语言变化。 */
export function dateTimeSecondsText(value: DateValue): string {
  const date = parsed(value);
  if (!date) return fallback(value);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}:${part('second')}`;
}

/** 日期输入值：固定时区的 YYYY-MM-DD；解析不了返回空串，不让坏数据进表单。 */
export function dayText(value: DateValue): string {
  const date = parsed(value);
  if (!date) return '';
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: APP_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/** 金额：两位小数（暂不接币符，避免改变现有页面的金额口径）。 */
export function moneyText(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

/** 数量：最多四位小数，不补零（与服务端 decimal(18,4) 口径一致）。 */
export function qtyText(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(
    value,
  );
}

/** 工时：两位小数。 */
export function hoursText(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

/** 百分比：传入 0–1 的小数，显示时保留一位小数。 */
export function percentText(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: 1,
  }).format(value);
}
