/**
 * 纯日期列（Postgres `date`）的稳定输出：字符串取前 10 位；Date 按本地年月日取。
 * 不用 `toISOString()`：pg 把 date 返回成本地零点的 Date，UTC+8 下会少一天。
 */
export function dateOnly(value: string | Date): string {
  if (typeof value === 'string') return value.slice(0, 10);
  const pad = (part: number): string => String(part).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

/** 业务时区（Asia/Shanghai）的今天；不依赖进程时区。 */
export function todayOnly(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

/** 时间戳（timestamptz）在业务时区的日期；纯日期字符串原样取前 10 位。 */
export function shanghaiDate(value: string | Date): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(value)) return value;
  const date = typeof value === 'string' ? new Date(value) : value;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
}
