/**
 * RS-PUR-005 / RS-INV-010 / 017 列表导出的 CSV 拼接，与 React 组件分开，
 * 让组件文件只导出组件（react-refresh 约束）。
 */
export interface ExportColumn<T> {
  readonly key: string;
  readonly label: string;
  readonly value: (row: T) => string | number | null | undefined;
}

function cell(value: string | number | null | undefined): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** 首行列名，其后每行按列映射取值；带 BOM 便于表格软件识别中文。 */
export function toCsv<T>(
  columns: readonly ExportColumn<T>[],
  rows: readonly T[],
): string {
  const lines = [
    columns.map((column) => cell(column.label)).join(','),
    ...rows.map((row) => columns.map((column) => cell(column.value(row))).join(',')),
  ];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function downloadCsv(filename: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL?.(url);
}
