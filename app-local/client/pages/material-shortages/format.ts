/** 缺料页的四个数量列统一四位小数、等宽数字；本页没有金额列。 */
export function qtyText(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 4,
    maximumFractionDigits: 4,
  }).format(value);
}
