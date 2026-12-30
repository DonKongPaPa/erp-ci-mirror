/**
 * 精确到秒的日期时间区间的纯计算：值统一是 Asia/Shanghai 的
 * `YYYY-MM-DDTHH:mm:ss+08:00`，空串表示不限。与日期时间区间控件分文件，
 * 方便按需复用与单测，也让组件文件只导出组件。
 */
export interface DateTimeRangeValue {
  readonly from: string;
  readonly to: string;
}

export type DateTimeRangePreset =
  | 'last15m'
  | 'lastHour'
  | 'today'
  | 'last24h'
  | 'last7d';

export const DATETIME_RANGE_PRESETS: readonly DateTimeRangePreset[] = [
  'last15m',
  'lastHour',
  'today',
  'last24h',
  'last7d',
];

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/u;

export function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function shanghaiParts(ms: number): {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
} {
  const date = new Date(ms + SHANGHAI_OFFSET_MS);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    second: date.getUTCSeconds(),
  };
}

/** 毫秒时刻 → Asia/Shanghai 的 `YYYY-MM-DDTHH:mm:ss+08:00`。 */
export function shanghaiIsoSecond(ms: number): string {
  const parts = shanghaiParts(ms);
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}T${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(parts.second)}+08:00`;
}

export interface DateTimeBoundParts {
  readonly date: string;
  readonly hour: string;
  readonly minute: string;
  readonly second: string;
}

/** 解析 URL / 值里的时间：`YYYY-MM-DD` 按当天 00:00:00，或任意可解析的 ISO 时刻。 */
export function parseDateTimeBound(value: string): DateTimeBoundParts | undefined {
  if (value === '') return undefined;
  const ms = DAY_ONLY.test(value)
    ? Date.parse(`${value}T00:00:00+08:00`)
    : Date.parse(value);
  if (Number.isNaN(ms)) return undefined;
  const parts = shanghaiParts(ms);
  return {
    date: `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`,
    hour: pad2(parts.hour),
    minute: pad2(parts.minute),
    second: pad2(parts.second),
  };
}

export function isoFromDateTimeParts(
  date: string,
  hour: string,
  minute: string,
  second: string,
): string {
  return `${date}T${hour}:${minute}:${second}+08:00`;
}

/** 快捷段与默认「近 7 天」：都按 Asia/Shanghai 口径取整到秒。 */
export function presetRange(
  preset: DateTimeRangePreset,
  now: Date = new Date(),
): DateTimeRangeValue {
  const nowMs = Math.floor(now.getTime() / 1000) * 1000;
  if (preset === 'today') {
    const parts = shanghaiParts(nowMs);
    const date = `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
    return {
      from: `${date}T00:00:00+08:00`,
      to: `${date}T23:59:59+08:00`,
    };
  }
  const span =
    preset === 'last15m'
      ? 15 * 60 * 1000
      : preset === 'lastHour'
        ? 60 * 60 * 1000
        : preset === 'last24h'
          ? 24 * 60 * 60 * 1000
          : 7 * 24 * 60 * 60 * 1000;
  return {
    from: shanghaiIsoSecond(nowMs - span),
    to: shanghaiIsoSecond(nowMs),
  };
}
