import { z } from 'zod';

import {
  DOC_PRINT_TEMPLATE_CODES,
  DOC_PRINT_TEMPLATE_DOC_TYPES,
} from '../doc-print-templates.js';

/** R-076 打印端点的 zod schema。docType 的取值在路由里判（非法值回 404 规则码，不是 400）。 */

/** 三条只读路由的 docType 写死在路径里，param 只有 docNo；痕迹路由两者都有。 */
export const PrintDocParam = z.object({
  docType: z.string().min(1).max(32).optional(),
  docNo: z.string().min(1).max(64),
});

const price = z.number().nullable().optional();
const approval = z.object({
  approver: z.literal(''),
  approvedAt: z.literal(''),
  approvalStatus: z.literal(''),
  approvalFlow: z.literal(''),
});

export const PrintLineSchema = z.object({
  seq: z.number(),
  itemCode: z.string(),
  itemName: z.string(),
  spec: z.string().nullable(),
  unit: z.string(),
  qty: z.number(),
  batchNo: z.string(),
  productionDate: z.string().nullable(),
  expiryDate: z.string().nullable(),
  note: z.string().nullable(),
  taxIncludedPrice: price,
  taxExcludedPrice: price,
  taxRate: price,
  taxAmount: price,
  taxIncludedAmount: price,
  amount: price,
});

const CompanyInfoSchema = z.object({
  name: z.string(),
  address: z.string(),
  phone: z.string(),
  bankName: z.string(),
  accountNo: z.string(),
});

export const PrintDataSchema = z.object({
  docType: z.string(),
  docNo: z.string(),
  docDate: z.string().nullable(),
  status: z.string(),
  header: z.object({
    warehouseName: z.string(),
    partnerName: z.string(),
    contactName: z.string(),
    deliveryAddress: z.string(),
    customerOrderNo: z.string(),
    projectName: z.string(),
    handlerName: z.string(),
    takerDepartmentName: z.string(),
    takerName: z.string(),
    remark: z.string(),
  }),
  lines: z.array(PrintLineSchema),
  party: z.object({ name: z.string(), contactName: z.string(), phone: z.string() }),
  totals: z.object({
    totalQty: z.number().nullable(),
    payableTotal: price,
    taxIncludedTotal: price,
    taxExcludedTotal: price,
    taxTotal: price,
    discountAmount: price,
  }),
  amountInWords: z.string().optional(),
  preparedBy: z.object({ id: z.string(), name: z.string() }),
  printedAt: z.string(),
  approval,
  printCount: z.number(),
  /** R-132：销售出库单落款用；内部领用与采购入库不带这个键。 */
  company: CompanyInfoSchema.optional(),
});

/** RS-MFG-012：工单打印版式；只有单头、成品摘要、锁定 BOM 与工序累计。 */
export const PrintWorkOrderDataSchema = z.object({
  docType: z.literal('work_order'),
  docNo: z.string(),
  name: z.string().nullable(),
  status: z.string(),
  product: z.object({
    code: z.string(),
    name: z.string(),
    spec: z.string().nullable(),
    unitCode: z.string(),
  }),
  planQty: z.number(),
  demandDate: z.string().nullable(),
  priority: z.string().nullable(),
  ownerName: z.string(),
  salesOrderNo: z.string(),
  lockedBom: z.object({ docNo: z.string(), version: z.string() }),
  remark: z.string(),
  operations: z.array(z.object({
    seq: z.number(),
    code: z.string(),
    name: z.string(),
    workCenterName: z.string(),
    planQty: z.number(),
    goodQty: z.number(),
    badQty: z.number(),
    status: z.string(),
  })),
  printedAt: z.string(),
});

/** RS-SET-027：模板列表只回元信息，不回模板内容或文件路径。 */
export const DocPrintTemplateSchema = z.object({
  code: z.enum(DOC_PRINT_TEMPLATE_CODES),
  name: z.string(),
  docType: z.enum(DOC_PRINT_TEMPLATE_DOC_TYPES),
  maxLines: z.number().int().positive(),
});
export const DocPrintTemplatesSchema = z.object({
  items: z.array(DocPrintTemplateSchema),
  /** docType 路径段 → 已设为默认的模板编码；没有行时为空对象。 */
  defaults: z.record(z.string(), z.string()),
});
export const SetDefaultTemplateBody = z.object({
  docType: z.enum(DOC_PRINT_TEMPLATE_DOC_TYPES),
  templateCode: z.enum(DOC_PRINT_TEMPLATE_CODES),
});
export const DefaultTemplatesResultSchema = z.object({
  defaultTemplates: z.record(z.string(), z.string()),
});

export const PrintMarkSchema = z.object({
  docNo: z.string(),
  printCount: z.number(),
  lastPrintedAt: z.string(),
  lastPrintedBy: z.string(),
});


/** 小修片 A 第 5 条：销售订单详情按订单查已过账出库单号。 */
export const SalesIssueDocLookupParam = z.object({
  orderId: z.string().min(1).max(64),
});
export const SalesIssueDocLookupSchema = z.object({
  docNo: z.string().nullable(),
});

/** R-132：客户单据打印数据（报价单 / 销售订单）。 */
export const CustomerDocParam = z.object({
  id: z.string().min(1).max(64),
});

export const CustomerPrintLineSchema = z.object({
  seq: z.number(),
  itemName: z.string(),
  spec: z.string().nullable(),
  unit: z.string(),
  qty: z.number(),
  price: price,
  deliveryDate: z.string().nullable(),
});

export const QuotationPrintDataSchema = z.object({
  docType: z.literal('quotation'),
  company: CompanyInfoSchema,
  docNo: z.string(),
  docDate: z.string(),
  validUntil: z.string().nullable(),
  customerName: z.string(),
  contactName: z.string().optional(),
  contactPhone: z.string().optional(),
  deliveryAddress: z.string().optional(),
  lines: z.array(CustomerPrintLineSchema),
  totals: z.object({
    taxIncludedTotal: price,
    taxExcludedTotal: price,
    taxTotal: price,
    discountAmount: price,
    payableTotal: price,
  }),
  remark: z.string(),
  handlerName: z.string(),
  voided: z.boolean(),
});

export const SalesOrderPrintDataSchema = z.object({
  docType: z.literal('sales_order'),
  company: CompanyInfoSchema,
  docNo: z.string(),
  docDate: z.string(),
  customerName: z.string(),
  contactName: z.string().optional(),
  contactPhone: z.string().optional(),
  deliveryAddress: z.string().optional(),
  lines: z.array(CustomerPrintLineSchema),
  totals: z.object({
    taxIncludedTotal: price,
    taxExcludedTotal: price,
    taxTotal: price,
  }),
  remark: z.string(),
  handlerName: z.string(),
  voided: z.boolean(),
});
