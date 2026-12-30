import { z } from 'zod';

/** R-065 第一片：支出与到票端点共用的 zod schema。业务规则留在服务层，先授权再读内容。 */
const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const id = z.string().min(1).max(64);
const code = z.string().min(1).max(32);
const money = z.number();
const status = z.enum(['draft', 'confirmed', 'void']);
const bindMode = z.enum(['purchase_order', 'none', 'payable_recon']);
// RS-FIN-004：销售订单只在支出单上开放；到票仍用原来的三种绑定方式。
const expenseBindMode = z.enum(['purchase_order', 'sale_order', 'payable_recon', 'none']);
const line = z.object({
  purchaseOrderId: id.optional(), payableReconId: id.optional(),
  salesOrderId: id.optional(),
  amount: money, note: z.string().max(500).optional(),
});
const fileIds = z.array(z.string().min(1).max(64)).optional();

const commonBody = {
  supplierId: id.nullable().optional(),
  handlerUserId: id.nullable().optional(),
  projectCode: code.nullable().optional(),
  remark: z.string().max(1000).optional(),
  fileIds,
  amount: money.optional(),
  lines: z.array(line).optional(),
};
const bankBody = {
  payeeName: z.string().max(128).nullable().optional(),
  payeeAccountNo: z.string().max(64).nullable().optional(),
  payeeBankName: z.string().max(128).nullable().optional(),
  payeeBankCode: z.string().max(32).nullable().optional(),
};

export const CreateExpenseBody = z.object({
  expenseDate: day,
  bindMode: expenseBindMode,
  expenseTypeCode: code.nullable().optional(),
  fundAccountCode: code.nullable().optional(),
  confirm: z.boolean().optional(),
  ...commonBody,
  ...bankBody,
});
export const UpdateExpenseBody = z.object({
  expenseDate: day.optional(),
  expenseTypeCode: code.nullable().optional(),
  fundAccountCode: code.nullable().optional(),
  bindMode: expenseBindMode.optional(),
  ...commonBody,
  ...bankBody,
});
export const CreateInvoiceReceiptBody = z.object({
  invoiceDate: day,
  bindMode,
  invoiceTypeCode: code.nullable().optional(),
  issuerName: z.string().max(128).nullable().optional(),
  invoiceNo: z.string().max(64).nullable().optional(),
  confirm: z.boolean().optional(),
  ...commonBody,
});
export const UpdateInvoiceReceiptBody = z.object({
  invoiceDate: day.optional(),
  invoiceTypeCode: code.nullable().optional(),
  issuerName: z.string().max(128).nullable().optional(),
  invoiceNo: z.string().max(64).nullable().optional(),
  bindMode: bindMode.optional(),
  ...commonBody,
});

const commonList = {
  status: status.optional(),
  supplierId: id.optional(),
  projectCode: code.optional(),
  handlerUserId: id.optional(),
  initiatorUserId: id.optional(),
  currencyCode: code.optional(),
  from: day.optional(),
  to: day.optional(),
  q: z.string().min(1).max(128).optional(),
  // R-021 条目 11：采购订单详情的到票 / 付款页签按行上的订单反查；不带时行为逐字不变。
  purchaseOrderId: id.optional(),
  page,
  pageSize,
};
export const ExpenseListQuery = z.object({
  ...commonList,
  // RS-SAL-022：销售订单详情的支出页签按行上的销售订单反查。
  salesOrderId: id.optional(),
  expenseTypeCode: code.optional(),
  fundAccountCode: code.optional(),
});
export const InvoiceReceiptListQuery = z.object({
  ...commonList,
  invoiceTypeCode: code.optional(),
  invoiceNo: z.string().max(64).optional(),
});
export const PayableListQuery = z.object({
  supplierId: id.optional(),
  status: z.string().optional(),
  q: z.string().min(1).max(128).optional(),
  page,
  pageSize,
});
/** 下拉把空关键词原样发成 `?q=`；空串与纯空白都等价于不传。 */
const optionQuery = z.string().max(128).optional()
  .transform((value) => (value === undefined || value.trim() === '' ? undefined : value));
export const SupplierOptionsQuery = z.object({
  q: optionQuery,
  page,
  pageSize,
});

const supplier = z.object({
  id: z.string(), code: z.string(), name: z.string(),
  payeeAccountNo: z.string().nullable(), payeeBankName: z.string().nullable(),
  payeeBankCode: z.string().nullable(),
});
const person = z.object({ userId: z.string(), name: z.string() });
const financeLine = z.object({
  id: z.string(), recordId: z.string(), purchaseOrderId: z.string(),
  payableReconId: z.string().nullable(), salesOrderId: z.string().nullable(), orderNo: z.string(),
  orderPayableAmount: z.number(), paidBefore: z.number().optional(),
  invoicedBefore: z.number().optional(), amount: z.number(), note: z.string().nullable(),
  requestAmount: z.number().nullable(), requestPaidAmount: z.number().nullable(),
  sourceRequestDocNo: z.string().nullable(),
});
const file = z.object({ id: z.string(), name: z.string(), contentType: z.string(), size: z.number() });
const commonRecord = {
  id: z.string(), docNo: z.string(), date: z.string(), status,
  payeeName: z.string().nullable(), supplier: supplier.nullable(),
  bindMode, handler: person.nullable(), projectCode: z.string().nullable(),
  projectLabel: z.string().nullable(), remark: z.string(), totalAmount: z.number(),
  confirmedAt: z.string().nullable(), voidedAt: z.string().nullable(),
  createdAt: z.string(), updatedAt: z.string(),
  lines: z.array(financeLine).optional(), files: z.array(file).optional(),
};
export const ExpenseSchema = z.object({
  ...commonRecord,
  expenseTypeCode: z.string().nullable(), expenseTypeLabel: z.string().nullable(),
  fundAccountCode: z.string().nullable(), fundAccountLabel: z.string().nullable(),
  payeeAccountNo: z.string().nullable(), payeeBankName: z.string().nullable(),
  payeeBankCode: z.string().nullable(),
  /** RS-FIN-003③：支出记录上的来源请款单号；手工新建为 null，键始终出现。 */
  sourceRequestDocNo: z.string().nullable(),
});
export const InvoiceReceiptSchema = z.object({
  ...commonRecord,
  invoiceTypeCode: z.string().nullable(), invoiceTypeLabel: z.string().nullable(),
  issuerName: z.string().nullable(), invoiceNo: z.string().nullable(),
});
const paged = <T extends z.ZodTypeAny>(item: T) =>
  z.object({ items: z.array(item), total: z.number(), page: z.number(), pageSize: z.number() });
export const ExpenseListSchema = paged(ExpenseSchema);
export const InvoiceReceiptListSchema = paged(InvoiceReceiptSchema);
export const PayableSchema = z.object({
  id: z.string(), orderNo: z.string(), orderDate: z.string(), status: z.string(),
  payableTotal: z.number().nullable(), paidAmount: z.number(), invoicedAmount: z.number(),
  unpaidAmount: z.number().nullable(), supplier: supplier.nullable(),
});
export const PayableListSchema = paged(PayableSchema);
export const SupplierOptionsSchema = paged(supplier);

/** RS-FIN-019：采购物品入库追踪表（财务侧只读）。行形状照 R-065.md:672-700。 */
const deliveryItem = z.object({
  id: z.string(), code: z.string(), name: z.string(), spec: z.string().nullable(),
  unitCode: z.string(), barcode: z.string().nullable(), categoryCode: z.string().nullable(),
});
export const DeliveryTrackingSchema = z.object({
  order: z.object({ id: z.string(), no: z.string(), date: z.string() }),
  partner: z.object({ id: z.string(), code: z.string(), name: z.string() }).nullable(),
  item: deliveryItem,
  taxIncludedPrice: z.number().nullable(), qty: z.number(),
  taxIncludedAmount: z.number().nullable(),
  doneQty: z.number(), returnQty: z.number(), actualQty: z.number(), pendingQty: z.number(),
  projectCode: z.string().nullable(), deliveryDate: z.string().nullable(),
  deliveryStatus: z.enum(['shipped', 'partial', 'none']),
  overdue: z.boolean(), overdueDays: z.number().nullable(),
});
export const DeliveryTrackingListSchema = z.array(DeliveryTrackingSchema);

/** R-138 第 4 节：作废前金额后果预览（只读）。 */
export const VoidPreviewQuery = z.object({
  docType: z.enum(['incomeRecords', 'saleInvoiceRecords', 'receivableRecons', 'payableRecons']),
  docId: id,
});
const previewValue = z.union([z.number(), z.string()]);
export const VoidPreviewSchema = z.object({
  targets: z.array(z.object({
    docType: z.string(), docNo: z.string(), field: z.string(), label: z.string(),
    before: previewValue, after: previewValue,
  })),
});
