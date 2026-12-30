import { z } from 'zod';

import { FileIdsSchema } from './schemas.js';

/**
 * R-020 端点的 zod schema。放在独立文件里（照 department-schemas.ts），
 * 避免和另一条分支往共享 schemas.ts 加物料 schema 时撞车。
 */

const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);
const isoDate = z.string().datetime({ offset: true });
const switchBoolean = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true');

const docType = z.enum(['in', 'out']);
const docStatus = z.enum(['draft', 'posted', 'void']);
const docReason = z.enum([
  'purchase_receipt', 'production_receipt', 'sales_return', 'other_in',
  'sales_issue', 'internal_use', 'purchase_return', 'other_out',
]);
// R-094：委外来源单据复用既有出入库端点，sourceType 扩到 outsourcingOrder。
const sourceType = z.enum(['purchase_order', 'sales_order', 'outsourcingOrder']);
// R-119 第二片：公开建单 / 改单也接住系统来源类型，交给路由给出明确的 422 规则码，
// 不让它们停留在 enum 的 400 校验错误里。
const requestSourceType = z.enum([
  'purchase_order', 'sales_order', 'outsourcingOrder',
  'productionIssue', 'materialReturn', 'workOrder',
]);
const warehouseStatus = z.enum(['active', 'inactive']);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const headerExtras = {
  docDate: day.nullable().optional(),
  partnerId: z.string().min(1).max(64).nullable().optional(),
  contactName: z.string().max(128).nullable().optional(),
  contactPhone: z.string().max(64).nullable().optional(),
  deliveryAddress: z.string().max(512).nullable().optional(),
  customerOrderNo: z.string().max(64).nullable().optional(),
  projectCode: z.string().max(32).nullable().optional(),
  handlerUserId: z.string().min(1).max(64).nullable().optional(),
  takerDepartmentId: z.string().min(1).max(64).nullable().optional(),
  takerUserId: z.string().min(1).max(64).nullable().optional(),
  // R-071 条目 3：出库单表头的物流与销售方文本快照；销售员必须是在职员工。
  logisticsCompany: z.string().max(128).nullable().optional(),
  logisticsNo: z.string().max(64).nullable().optional(),
  sellerName: z.string().max(128).nullable().optional(),
  salespersonUserId: z.string().min(1).max(64).nullable().optional(),
  discountAmount: z.number().optional(),
  fileIds: FileIdsSchema,
  // R-070：可选挂点。不带这个键的建单请求逐字节照旧。
  inspectionId: z.string().min(1).max(64).optional(),
  // R-070 加片二：完工入库可选挂 FQC 检验单；不带这个键的路径逐字节照旧。
  fqcInspectionId: z.string().min(1).max(64).optional(),
  // R-117：销售出库可选挂 OQC 检验单；不带这个键的路径逐字节照旧。
  oqcInspectionId: z.string().min(1).max(64).optional(),
  // R-020 复刻波 3：完工入库可选挂工单；reason=production_receipt 时必须给。
  workOrderId: z.string().min(1).max(64).optional(),
  // RS-INV-002：勾选（或缺省）时服务端发号、忽略 docNo；显式 false 才用手填号。
  // 长度在这里挡（>64 是 400），非空与唯一由服务层按规则码回。
  useSystemNumber: z.boolean().optional(),
  docNo: z.string().max(64).optional(),
} as const;

/**
 * R-117 特批放行：理由在 schema 里可选，必填由 recordOperation 统一守（400
 * OPLOG_REASON_REQUIRED），与作废理由同一口径。
 */
export const OqcWaiveBody = z.object({
  reason: z.string().max(1000).optional(),
});

export const WarehouseListQuery = z.object({
  status: warehouseStatus.optional(),
  q: z.string().min(1).max(128).optional(),
  page,
  pageSize,
});

export const CreateWarehouseBody = z.object({
  code: z.string().min(1).max(32),
  name: z.string().min(1).max(128),
  status: warehouseStatus.optional(),
  note: z.string().max(500).optional(),
});

/** passthrough：路由要先看见 `code` 这个不可改的键再拒绝它，不能让 zod 静默剥掉。 */
export const UpdateWarehouseBody = z
  .object({
    name: z.string().min(1).max(128).optional(),
    status: warehouseStatus.optional(),
    note: z.string().max(500).optional(),
  })
  .passthrough();

/**
 * 数量与明细的**业务规则**留在服务层（422 STOCK_LINE_INVALID），不写成 zod 的
 * positive()/min(1)：那样会在授权之前先回 400，既违反「先授权后读内容」，也拿不到规则码。
 * 这里只挡类型与长度；缺明细按空数组交给服务判定。
 */
export const StockLineBody = z.object({
  itemId: z.string().min(1).max(64),
  warehouseId: z.string().min(1).max(64),
  batchNo: z.string().max(64).optional(),
  qty: z.number(),
  // R-070：只对带 inspectionId 的采购入库生效，服务端校验后不落明细列。
  inspectionLineId: z.string().min(1).max(64).optional(),
  // R-070 加片二：只对带 fqcInspectionId 的完工入库生效，服务端校验后不落明细列。
  fqcInspectionLineId: z.string().min(1).max(64).optional(),
  // R-071 条目 3：单位关系 / 基本单位数量 / 辅助单位，只记录，不参与数量与金额。
  unitRelation: z.string().max(32).nullable().optional(),
  baseQty: z.number().nullable().optional(),
  auxUnit: z.string().max(32).nullable().optional(),
  taxIncludedPrice: z.number().nullable().optional(),
  taxExcludedPrice: z.number().nullable().optional(),
  taxRate: z.number().nullable().optional(),
  productionDate: day.nullable().optional(),
  expiryDate: day.nullable().optional(),
  note: z.string().max(500).nullable().optional(),
});

export const CreateStockDocBody = z.object({
  docType,
  reason: docReason,
  remark: z.string().max(1000).optional(),
  sourceType: requestSourceType.optional(),
  sourceId: z.string().min(1).max(64).optional(),
  // R-092：完工入库扫单台码时与 workOrderId（在 headerExtras 里）一起传入；两个键要么一起有，要么都不带。
  productUnitCodes: z.array(z.string().min(1).max(64)).max(100).optional(),
  ...headerExtras,
  lines: z.array(StockLineBody).default([]),
}).passthrough();

export const UpdateStockDocBody = z.object({
  reason: docReason.optional(),
  remark: z.string().max(1000).optional(),
  sourceType: requestSourceType.optional(),
  sourceId: z.string().min(1).max(64).optional(),
  ...headerExtras,
  lines: z.array(StockLineBody).default([]),
}).passthrough();

export const DocListQuery = z.object({
  docType: docType.optional(),
  status: docStatus.optional(),
  reason: docReason.optional(),
  partnerId: z.string().min(1).max(64).optional(),
  // R-096 第二片：出入库没有类型的 partnerId 列；按原因判侧（不能按 doc_type）——
  // 销售出库 / 销售退货算客户；采购入库 / 采购退货 / 委外回厂（other_in）/ 委外领料（other_out）算供应商。
  customerId: z.string().min(1).max(64).optional(),
  supplierId: z.string().min(1).max(64).optional(),
  projectCode: z.string().max(32).optional(),
  handlerUserId: z.string().min(1).max(64).optional(),
  takerDepartmentId: z.string().min(1).max(64).optional(),
  stocktakingId: z.string().min(1).max(64).optional(),
  transferDocId: z.string().min(1).max(64).optional(),
  returnDocId: z.string().min(1).max(64).optional(),
  // R-071 条目 4：仓库 / 物料按明细筛单据；来源单据类型放开到六种（过滤用，不建单）。
  warehouseId: z.string().min(1).max(64).optional(),
  itemId: z.string().min(1).max(64).optional(),
  sourceType: z.enum([
    'purchase_order', 'sales_order', 'outsourcingOrder',
    'productionIssue', 'materialReturn', 'workOrder',
  ]).optional(),
  sourceId: z.string().min(1).max(64).optional(),
  // RS-SAL-022：销售订单详情的出库页签按来源销售单反查；只读筛选，不加列。
  salesOrderId: z.string().min(1).max(64).optional(),
  dateField: z.literal('docDate').optional(),
  q: z.string().min(1).max(128).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  page,
  pageSize,
  includeVoid: switchBoolean.optional(),
});

export const BalanceListQuery = z.object({
  itemId: z.string().min(1).max(64).optional(),
  warehouseId: z.string().min(1).max(64).optional(),
  q: z.string().min(1).max(64).optional(),
  // RS-INV-028：批次号精确筛选；q 仍是包含搜索。
  batchNo: z.string().min(1).max(64).optional(),
  page,
  pageSize,
});

/**
 * R-020 复刻补齐第二批：库存明细查询。`q` 搜物品编码 / 名称 / 条码；`categoryId` 按类目 id 筛
 * （items 上存的是类目编码，服务端换算）；`warehouseId` 只回在该仓有库存或占用的物品。
 */
export const StockDetailListQuery = z.object({
  q: z.string().max(64).optional(),
  categoryId: z.string().min(1).max(64).optional(),
  warehouseId: z.string().min(1).max(64).optional(),
  page,
  pageSize,
});

const StockDetailRowSchema = z.object({
  // 物品摘要七键，不带两个基准价。
  item: z.object({
    id: z.string(),
    code: z.string(),
    name: z.string(),
    spec: z.string().nullable(),
    unitCode: z.string(),
    barcode: z.string().nullable(),
    categoryCode: z.string().nullable(),
  }),
  qty: z.number(),
  salesOccupiedQty: z.number(),
  productionOccupiedQty: z.number(),
  availableQty: z.number(),
  purchaseInTransitQty: z.number(),
  productionQty: z.number(),
  projectedAvailableQty: z.number(),
  // 三键只在会话持物品的价格动作时出现；键不出现、不是 null（基准价本身可为 null）。
  basePurchasePrice: z.number().nullable().optional(),
  baseSalesPrice: z.number().nullable().optional(),
  referenceAmount: z.number().optional(),
  byWarehouse: z.array(z.object({
    warehouse: z.object({ id: z.string(), name: z.string() }),
    qty: z.number(),
  })),
});

export const TransactionListQuery = z.object({
  itemId: z.string().min(1).max(64).optional(),
  warehouseId: z.string().min(1).max(64).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  // RS-INV-028：批次号精确筛选；时间范围照旧。
  batchNo: z.string().min(1).max(64).optional(),
  page,
  pageSize,
});

const WarehouseSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  status: warehouseStatus,
  note: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const StockDocLineSchema = z.object({
  id: z.string(),
  docId: z.string(),
  itemId: z.string(),
  warehouseId: z.string(),
  batchNo: z.string(),
  qty: z.number(),
  // R-071 条目 3：单位关系 / 基本单位数量 / 辅助单位，只记录。
  unitRelation: z.string().nullable().optional(),
  baseQty: z.number().nullable().optional(),
  auxUnit: z.string().nullable().optional(),
  productionDate: z.string().nullable().optional(),
  expiryDate: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
  taxRate: z.number().nullable().optional(),
  taxIncludedPrice: z.number().nullable().optional(),
  taxExcludedPrice: z.number().nullable().optional(),
  taxExcludedAmount: z.number().nullable().optional(),
  taxAmount: z.number().nullable().optional(),
  taxIncludedAmount: z.number().nullable().optional(),
});

const StockDocSchema = z.object({
  id: z.string(),
  docNo: z.string(),
  docType,
  reason: docReason,
  status: docStatus,
  remark: z.string(),
  sourceType: sourceType.nullable(),
  sourceId: z.string().nullable(),
  sourceSystem: z.string().nullable().optional(),
  sourceKey: z.string().nullable().optional(),
  legacyLinks: z.array(z.object({
    relation: z.string(), domain: z.string(), docNo: z.string(), id: z.string().nullable(),
  })).optional(),
  createdById: z.string(),
  postedAt: z.string().nullable(),
  postedById: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  docDate: z.string().nullable().optional(),
  partnerId: z.string().nullable().optional(),
  contactName: z.string().nullable().optional(),
  contactPhone: z.string().nullable().optional(),
  deliveryAddress: z.string().nullable().optional(),
  customerOrderNo: z.string().nullable().optional(),
  projectCode: z.string().nullable().optional(),
  handlerUserId: z.string().nullable().optional(),
  handler: z.object({ userId: z.string(), name: z.string() }).nullable().optional(),
  takerDepartmentId: z.string().nullable().optional(),
  takerUserId: z.string().nullable().optional(),
  taker: z.object({ userId: z.string(), name: z.string() }).nullable().optional(),
  takerDepartment: z.object({ id: z.string(), name: z.string() }).nullable().optional(),
  partner: z.object({ id: z.string(), code: z.string(), name: z.string() }).nullable().optional(),
  // R-071 条目 3：出库单表头的物流与销售方；销售员只回标识与姓名。
  logisticsCompany: z.string().nullable().optional(),
  logisticsNo: z.string().nullable().optional(),
  sellerName: z.string().nullable().optional(),
  salesperson: z.object({ userId: z.string(), name: z.string() }).nullable().optional(),
  totalQty: z.number().nullable().optional(),
  stocktakingId: z.string().optional(),
  transferDocId: z.string().optional(),
  // R-117：带 OQC 要求的出库单才回这个键。
  oqcInspectionId: z.string().optional(),
  // R-119 第二片：手工其他出库提交审批后才回审批单标识与状态。
  approvalId: z.string().optional(),
  approvalStatus: z.enum([
    'draft', 'submitted', 'processing', 'approved', 'rejected', 'returned', 'aborted',
  ]).optional(),
  discountAmount: z.number().optional(),
  taxIncludedTotal: z.number().nullable().optional(),
  taxExcludedTotal: z.number().nullable().optional(),
  taxTotal: z.number().nullable().optional(),
  payableTotal: z.number().nullable().optional(),
  files: z.array(z.object({
    id: z.string(), name: z.string(), contentType: z.string(), size: z.number(),
  })).optional(),
  lines: z.array(StockDocLineSchema),
});

const BalanceSchema = z.object({
  itemId: z.string(),
  warehouseId: z.string(),
  batchNo: z.string(),
  qty: z.number(),
  openingCost: z.number().nullable().optional(),
  openingCostCurrency: z.string().nullable().optional(),
});

const TransactionSchema = z.object({
  id: z.string(),
  docId: z.string(),
  docLineId: z.string(),
  docNo: z.string(),
  itemId: z.string(),
  warehouseId: z.string(),
  batchNo: z.string(),
  qtyDelta: z.number(),
  balanceAfter: z.number(),
  at: z.string(),
  byUserId: z.string(),
});

const paged = <T extends z.ZodTypeAny>(item: T) =>
  z.object({
    items: z.array(item),
    total: z.number(),
    page: z.number(),
    pageSize: z.number(),
  });

export const WarehouseListSchema = paged(WarehouseSchema);
export const StockDocSchemaOut = StockDocSchema;
/** R-022 第 8 条：列表行比详情多一个仓库数组（该单明细涉及的仓库，去重）。 */
/** R-071 条目 4：列表行还带物品概要四键数组（由明细联物料拼出，只读）。 */
export const StockDocListSchema = paged(StockDocSchema.omit({ lines: true }).extend({
  warehouses: z.array(z.object({ id: z.string(), name: z.string() })),
  itemSummary: z.array(z.object({
    code: z.string(),
    name: z.string(),
    spec: z.string().nullable(),
    unitCode: z.string(),
  })),
}));
export const BalanceListSchema = paged(BalanceSchema);
export const StockDetailListSchema = paged(StockDetailRowSchema);
export const TransactionListSchema = paged(TransactionSchema);
