import { PRINT_DOC_TYPES, type PrintDocTypePath } from './doc-print-resources.js';

/**
 * RS-SET-027：三张内置打印模板是代码常量，不建模板表、不做设计器（R-072 第三批）。
 * 三张都对应旧系统每天打印的三种单，都是三联二等分；`maxLines` 取设计器里拍到的旧系统
 * 现值 20（功能清单 §2.14），不是新造的业务规则。`name` 是 i18n 键，由设置页翻译。
 */
export const DOC_PRINT_TEMPLATE_CODES = [
  'internal-use-triplicate',
  'sales-issue-triplicate',
  'purchase-receipt-triplicate',
] as const;
export type DocPrintTemplateCode = (typeof DOC_PRINT_TEMPLATE_CODES)[number];

export interface DocPrintTemplate {
  readonly code: DocPrintTemplateCode;
  readonly name: string;
  readonly docType: PrintDocTypePath;
  readonly maxLines: number;
}

export const DOC_PRINT_TEMPLATES: readonly DocPrintTemplate[] = [
  {
    code: DOC_PRINT_TEMPLATE_CODES[0],
    name: 'docPrintTemplates.name.internalUse',
    docType: 'internal-use',
    maxLines: 20,
  },
  {
    code: DOC_PRINT_TEMPLATE_CODES[1],
    name: 'docPrintTemplates.name.salesIssue',
    docType: 'sales-issue',
    maxLines: 20,
  },
  {
    code: DOC_PRINT_TEMPLATE_CODES[2],
    name: 'docPrintTemplates.name.purchaseReceipt',
    docType: 'purchase-receipt',
    maxLines: 20,
  },
];

export const templateByCode = (code: string): DocPrintTemplate | undefined =>
  DOC_PRINT_TEMPLATES.find((template) => template.code === code);

/** 默认模板不存在时用第一张；只借它的 maxLines，不回任何模板内容或文件路径。 */
export const maxLinesOf = (
  docType: string,
  defaults: Readonly<Record<string, string>>,
): number => {
  const code = defaults[docType];
  const template = (code === undefined ? undefined : templateByCode(code)) ?? DOC_PRINT_TEMPLATES[0];
  return template.maxLines;
};

/** docType 取值只来自打印资源映射，避免和三个打印端点漂移。 */
export const DOC_PRINT_TEMPLATE_DOC_TYPES = Object.keys(
  PRINT_DOC_TYPES,
) as [PrintDocTypePath, ...PrintDocTypePath[]];
