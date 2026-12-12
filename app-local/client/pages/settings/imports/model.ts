/** 模板顺序与服务端端点、样例文件、页面页签一致；stockDocs 为 RS-INV-010 / 017，quotations 为 RS-SAL-032，boms 为 RS-ITM-023，staff 为 RS-SET-002 新增。 */
export const IMPORT_KINDS = [
  'items',
  'partners',
  'warehouses',
  'bizDict',
  'openingStock',
  'stockDocs',
  'quotations',
  'boms',
  'staff',
] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];
