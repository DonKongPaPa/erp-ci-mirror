import { z } from 'zod';

import { FileIdsSchema } from './schemas.js';

/**
 * R-021/R-022 端点的 zod schema，放在独立文件里（照 inventory-schemas.ts），
 * 不与共享 schemas.ts 撞车。
 *
 * 业务规则（数量为正、明细非空、引用有效、剩余数量）一律留在服务层，
 * 这里只挡类型与长度：否则无授权者会先拿到 400，违反「先授权后读内容」，
 * 也拿不到 422 的规则码。
 */
const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);
const isoDate = z.string().datetime({ offset: true });
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const id = z.string().min(1).max(64);
const remark = z.string().max(1000);

const purchaseStatus = z.enum([
  'draft', 'ordered', 'partially_received', 'received', 'cancelled',
]);
const salesStatus = z.enum([
  'draft', 'ordered', 'partially_shipped', 'shipped', 'cancelled',
]);

const lineInput = z.object({
  itemId: id,
  qty: z.number(),
  price: z.number().nullable().optional(),
  taxExcludedPrice: z.number().nullable().optional(),
  taxRate: z.number().nullable().optional(),
  deliveryDate: day.nullable().optional(),
  note: z.string().max(500).nullable().optional(),
  // RS-SAL-005：单位关系 / 基本单位数量 / 辅助单位，照出入库明细只记录。
  unitRelation: z.string().max(32).nullable().optional(),
  baseQty: z.number().nullable().optional(),
  auxUnit: z.string().max(32).nullable().optional(),
});
const issueLineInput = z.object({ lineId: id, qty: z.number() });

const commonList = {
  q: z.string().min(1).max(128).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  dateField: z.literal('orderDate').optional(),
  projectCode: id.optional(),
  handlerUserId: id.optional(),
  deliveryFrom: day.optional(),
  deliveryTo: day.optional(),
  page,
  pageSize,
} as const;
const headerExtras = {
  warehouseId: id.nullable().optional(),
  contactName: z.string().max(128).nullable().optional(),
  contactPhone: z.string().max(64).nullable().optional(),
  deliveryAddress: z.string().max(512).nullable().optional(),
  settlementCode: id.nullable().optional(),
  projectCode: id.nullable().optional(),
  handlerUserId: id.nullable().optional(),
  discountAmount: z.number().optional(),
  fileIds: FileIdsSchema,
} as const;

export const PurchaseOrderListQuery = z.object({
  ...commonList,
  status: purchaseStatus.optional(),
  supplierId: id.optional(),
});
export const SalesOrderListQuery = z.object({
  ...commonList,
  status: salesStatus.optional(),
  customerId: id.optional(),
  // R-022 复刻补齐第 4 条：销售订单列表的六个新筛选，可叠加。
  itemId: id.optional(),
  receiptStatus: z.enum(['none', 'partial', 'done']).optional(),
  invoiceStatus: z.enum(['none', 'partial', 'done']).optional(),
  settlementCode: id.optional(),
  currencyCode: id.optional(),
  // R-022 复刻补齐（第三批）RS-SAL-004：按销售方字典码筛选。
  salesPartyCode: id.optional(),
  // RS-SAL-019②：可排的列名与前端列 id 同名；只放表头真实存在的列，非法值由 zod 挡成 400。
  sort: z.enum(['orderNo', 'orderDate', 'payableTotal']).optional(),
  order: z.enum(['asc', 'desc']).optional(),
});
/** R-071 条目 5：仓管选单的窄读多四个按物料筛的键；普通列表端点不声明它们。 */
const narrowExtras = {
  orderNo: z.string().min(1).max(64).optional(),
  itemCode: z.string().min(1).max(64).optional(),
  itemName: z.string().min(1).max(128).optional(),
  spec: z.string().min(1).max(128).optional(),
} as const;
export const PurchaseOrderNarrowQuery = PurchaseOrderListQuery.extend(narrowExtras);
// 窄读端点不排序：去掉继承来的排序键，契约与改动前一致（仓管选单不受影响）。
export const SalesOrderNarrowQuery =
  SalesOrderListQuery.omit({ sort: true, order: true }).extend(narrowExtras);

export const CreatePurchaseOrderBody = z.object({
  supplierId: id,
  orderDate: day,
  remark: remark.optional(),
  ...headerExtras,
  // RS-PUR-023：上游销售订单可空；空值表示不绑定，只有采购 schema 收这个键。
  upstreamSalesOrderId: id.nullable().optional(),
  lines: z.array(lineInput).default([]),
});
export const UpdatePurchaseOrderBody = z.object({
  supplierId: id.optional(),
  orderDate: day.optional(),
  remark: remark.optional(),
  ...headerExtras,
  upstreamSalesOrderId: id.nullable().optional(),
  lines: z.array(lineInput).optional(),
});
export const CreateSalesOrderBody = z.object({
  customerId: id,
  orderDate: day,
  remark: remark.optional(),
  customerOrderNo: z.string().max(64).nullable().optional(),
  // RS-SAL-004：销售方存字典码；空值表示未填。
  salesPartyCode: z.string().max(32).nullable().optional(),
  ...headerExtras,
  lines: z.array(lineInput).default([]),
});
/** R-022 第三批 RS-SAL-016：复制只收一个新日期；空 body 合法。 */
export const CopySalesOrderBody = z.object({
  orderDate: day.optional(),
});
export const UpdateSalesOrderBody = z.object({
  customerId: id.optional(),
  orderDate: day.optional(),
  remark: remark.optional(),
  customerOrderNo: z.string().max(64).nullable().optional(),
  salesPartyCode: z.string().max(32).nullable().optional(),
  ...headerExtras,
  lines: z.array(lineInput).optional(),
});

/** 生成单据：body 至少给仓库；lines 省略即按剩余全量生成。 */
export const CreateReceiptBody = z.object({
  warehouseId: id,
  lines: z.array(issueLineInput).optional(),
});
export const CreateIssueBody = CreateReceiptBody;

const partnerSummary = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  status: z.enum(['active', 'inactive']),
});
const orderLine = z.object({
  id: z.string(),
  orderId: z.string(),
  itemId: z.string(),
  qty: z.number(),
  price: z.number().nullable().optional(),
  taxRate: z.number().nullable().optional(),
  taxExcludedPrice: z.number().nullable().optional(),
  taxExcludedAmount: z.number().nullable().optional(),
  taxAmount: z.number().nullable().optional(),
  taxIncludedAmount: z.number().nullable().optional(),
  deliveryDate: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
  // RS-SAL-005：老单据没有这三列时是 null。
  unitRelation: z.string().nullable().optional(),
  baseQty: z.number().nullable().optional(),
  auxUnit: z.string().nullable().optional(),
  receivedQty: z.number().optional(),
  shippedQty: z.number().optional(),
  remainingQty: z.number(),
});
const commonOrder = {
  id: z.string(),
  orderNo: z.string(),
  orderDate: z.string(),
  remark: z.string(),
  submittedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  sourceSystem: z.string().nullable().optional(),
  sourceKey: z.string().nullable().optional(),
  warehouseId: z.string().nullable().optional(),
  contactName: z.string().nullable().optional(),
  contactPhone: z.string().nullable().optional(),
  deliveryAddress: z.string().nullable().optional(),
  settlementCode: z.string().nullable().optional(),
  projectCode: z.string().nullable().optional(),
  handlerUserId: z.string().nullable().optional(),
  handler: z.object({ userId: z.string(), name: z.string() }).nullable().optional(),
  totalQty: z.number().nullable().optional(),
  latestDeliveryDate: z.string().nullable().optional(),
  discountAmount: z.number().optional(),
  taxIncludedTotal: z.number().nullable().optional(),
  taxExcludedTotal: z.number().nullable().optional(),
  taxTotal: z.number().nullable().optional(),
  payableTotal: z.number().nullable().optional(),
  paidAmount: z.number().optional(),
  invoicedAmount: z.number().optional(),
  files: z.array(z.object({
    id: z.string(), name: z.string(), contentType: z.string(), size: z.number(),
  })).optional(),
  legacyLinks: z.array(z.object({
    relation: z.string(), domain: z.string(), docNo: z.string(), id: z.string().nullable(),
  })).optional(),
} as const;
const purchaseOrder = z.object({
  ...commonOrder,
  status: purchaseStatus,
  supplierId: z.string(),
  supplier: partnerSummary.nullable(),
  // RS-PUR-023：上游回链与打印记录状态；老单据读回也有 printStatus=unprinted。
  upstreamSalesOrderId: z.string().nullable().optional(),
  upstreamSalesOrderNo: z.string().nullable().optional(),
  printStatus: z.enum(['unprinted', 'printed']).optional(),
  lines: z.array(orderLine),
});
const salesOrder = z.object({
  ...commonOrder,
  status: salesStatus,
  customerId: z.string(),
  customerOrderNo: z.string().nullable().optional(),
  // R-022 复刻补齐第 4 条：币种只留一枚列；老单据没有值就是 null。
  currencyCode: z.string().nullable().optional(),
  // R-022 复刻补齐（第三批）RS-SAL-004：销售方码与名称（字典缺名时名称回码）。
  salesPartyCode: z.string().nullable().optional(),
  salesParty: z.object({ code: z.string(), name: z.string() }).nullable(),
  customer: partnerSummary.nullable(),
  // R-022 复刻波 1：报价转出的订单才有值；空值是 null，老客户端形状不变。
  quotationId: z.string().nullable(),
  lines: z.array(orderLine),
});

const paged = <T extends z.ZodTypeAny>(item: T) =>
  z.object({
    items: z.array(item),
    total: z.number(),
    page: z.number(),
    pageSize: z.number(),
  });
export const PurchaseOrderSchemaOut = purchaseOrder;
export const SalesOrderSchemaOut = salesOrder;
const orderItemSummary = z.object({
  code: z.string(), name: z.string(), spec: z.string().nullable(), unitCode: z.string(),
});
export const PurchaseOrderListSchema = paged(
  purchaseOrder.omit({ lines: true, supplier: true, handler: true })
    .extend({ itemSummary: z.array(orderItemSummary) }),
);
// R-022 复刻补齐第 4 条返工：handler 只在详情回，两个列表行的形状都不带这个键。
export const SalesOrderListSchema = paged(
  salesOrder.omit({ lines: true, customer: true, handler: true })
    .extend({
      itemSummary: z.array(orderItemSummary),
      // R-022 复刻补齐第 4 条：列表行只回客户的三个键；两个窄状态与币种一并带上。
      customer: z.object({ id: z.string(), code: z.string(), name: z.string() }).nullable(),
      currencyCode: z.string().nullable(),
      receiptStatus: z.enum(['none', 'partial', 'done']),
      invoiceStatus: z.enum(['none', 'partial', 'done']),
    }),
);

/** R-022 复刻补齐第 4 条：页脚合计只回这三个数；没有 viewPrice 时两个金额键不出现。 */
export const OrderSummarySchema = z.object({
  pageTotal: z.number().optional(),
  allTotal: z.number().optional(),
  count: z.number(),
});


/** 仓管窄形状：明确列出允许出现的键，价格、备注、经办人、项目、优惠都不在里头。 */
const narrowItem = z.object({
  id: z.string(), code: z.string(), name: z.string(),
  spec: z.string().nullable(), unitCode: z.string(),
});
const narrowPartner = z.object({
  id: z.string(), code: z.string(), name: z.string(),
  contactName: z.string().nullable(), phone: z.string().nullable(),
});
const narrowLine = z.object({
  id: z.string(), orderId: z.string(), itemId: z.string(),
  qty: z.number(), remainingQty: z.number(),
  receivedQty: z.number().optional(), shippedQty: z.number().optional(),
  deliveryDate: z.string().nullable(), item: narrowItem,
});
const narrowOrder = z.object({
  id: z.string(), orderNo: z.string(), orderDate: z.string(), status: z.string(),
  warehouseId: z.string().nullable(), latestDeliveryDate: z.string().nullable(),
  contactName: z.string().nullable(), contactPhone: z.string().nullable(),
  supplier: narrowPartner.nullable().optional(),
  customer: narrowPartner.nullable().optional(),
  itemSummary: z.array(orderItemSummary),
  lines: z.array(narrowLine),
});
export const ReceivableOrderListSchema = paged(narrowOrder);
export const ShippableOrderListSchema = ReceivableOrderListSchema;

/** R-021 条目 8：采购从销售订单选料的窄读。只有单号、日期、物品与数量。 */
export const PurchaseOptionsQuery = z.object({
  orderNo: z.string().min(1).max(64).optional(),
  from: day.optional(),
  to: day.optional(),
  page,
  pageSize,
});
const purchaseOptionLine = z.object({
  itemId: z.string(), itemCode: z.string(), itemName: z.string(),
  spec: z.string().nullable(), unitCode: z.string(), qty: z.number(),
});
const purchaseOption = z.object({
  id: z.string(),
  orderNo: z.string(),
  orderDate: z.string(),
  itemSummary: z.array(orderItemSummary),
  lines: z.array(purchaseOptionLine),
});
export const PurchaseOptionsListSchema = paged(purchaseOption);
