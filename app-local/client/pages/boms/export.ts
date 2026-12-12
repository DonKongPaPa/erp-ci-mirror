import type { ExportColumn } from '#components/erp/list-import-export-csv';

import type { BomSummary } from './client.js';

/**
 * RS-ITM-023：BOM 导出只有一份列定义与一个文件名，列表与详情共用。
 * 导出是纯前端动作（把已加载的行拼成 UTF-8 CSV），没有导出端点，也不按 id 另取一次数。
 */
export const BOMS_EXPORT_FILENAME = 'boms.csv';

export function bomExportColumns(
  t: (key: string) => string,
): readonly ExportColumn<BomSummary>[] {
  return [
    { key: 'docNo', label: t('boms.columns.docNo'), value: (row) => row.docNo },
    { key: 'version', label: t('boms.fields.version'), value: (row) => row.version },
    {
      key: 'product',
      label: t('boms.fields.product'),
      value: (row) => `${row.product.code} ${row.product.name}`,
    },
    {
      key: 'effectiveFrom',
      label: t('boms.fields.effectiveFrom'),
      value: (row) => row.effectiveFrom,
    },
    {
      key: 'effectiveTo',
      label: t('boms.fields.effectiveTo'),
      value: (row) => row.effectiveTo ?? '',
    },
    {
      key: 'dailyOutput',
      label: t('boms.fields.dailyOutput'),
      value: (row) => row.dailyOutput ?? '',
    },
    {
      key: 'groupCode',
      label: t('boms.fields.group'),
      value: (row) => row.groupCode ?? '',
    },
    { key: 'status', label: t('erp.fields.status'), value: (row) => row.status },
  ];
}
