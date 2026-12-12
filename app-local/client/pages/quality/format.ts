import { dateText } from '../../lib/format.js';

/** 页面统一的时间显示：带年份的月日时分，固定应用时区。解析不了就原样显示。 */
export function formatTime(value: string, locale: string): string {
  return dateText(value, locale);
}
