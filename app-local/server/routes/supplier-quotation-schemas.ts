import { z } from 'zod';

/**
 * 复刻补齐（采购与库存流水线，R-071 条目 10 / R-015）：
 * 供应商报价五个端点的请求与响应形状。
 */
const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);
const id = z.string().min(1).max(64);
const isoDateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const nullableDate = z
  .union([isoDateOnly, z.literal(''), z.null()])
  .optional();
const nullableText = (max: number) =>
  z.union([z.string().trim().max(max), z.literal(''), z.null()]).optional();

export const SupplierRefSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
});

/** 物品摘要只有编号 / 名称 / 规格 / 单位；两个基准价不在这里（条目 10 暴露面）。 */
export const QuotationItemRefSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  spec: z.string().nullable(),
  unitCode: z.string().nullable(),
});

export const SupplierQuotationViewSchema = z.object({
  id: z.string(),
  quotationNo: z.string(),
  sourceKey: z.string().nullable(),
  supplierId: z.string(),
  itemId: z.string(),
  quoteMethod: z.string(),
  quoteDate: z.string(),
  validFrom: z.string().nullable(),
  validUntil: z.string().nullable(),
  taxIncludedPrice: z.number(),
  remark: z.string(),
  status: z.enum(['active', 'void']),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const SupplierQuotationListRowSchema = SupplierQuotationViewSchema.extend({
  supplier: SupplierRefSchema,
  item: QuotationItemRefSchema,
});

export const SupplierQuotationPageSchema = z.object({
  items: z.array(SupplierQuotationListRowSchema),
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
});

export const SupplierQuotationDetailSchema = SupplierQuotationListRowSchema.extend({
  files: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      contentType: z.string(),
      size: z.number(),
    }),
  ),
});

export const SupplierQuotationListQuery = z.object({
  supplierId: id.optional(),
  itemId: id.optional(),
  quoteMethod: z.string().trim().min(1).max(16).optional(),
  from: isoDateOnly.optional(),
  to: isoDateOnly.optional(),
  validOn: isoDateOnly.optional(),
  q: z.string().trim().max(120).optional(),
  page,
  pageSize,
});

export const CreateSupplierQuotationBody = z.object({
  sourceKey: z.string().trim().max(64).nullable().optional(),
  supplierId: id,
  itemId: id,
  quoteMethod: z.string().trim().max(16).nullable().optional(),
  quoteDate: nullableDate,
  validFrom: nullableDate,
  validUntil: nullableDate,
  // 负数与小数位不在这里拦：设计定的是 422 QUOTATION_PRICE_INVALID，由服务端规则判。
  taxIncludedPrice: z.number(),
  remark: nullableText(500),
  fileIds: z.array(z.string().min(1)).max(10).optional(),
});

export const UpdateSupplierQuotationBody = z
  .object({
    sourceKey: z.string().trim().max(64).nullable().optional(),
    supplierId: id.optional(),
    itemId: id.optional(),
    quoteMethod: z.string().trim().max(16).nullable().optional(),
    quoteDate: nullableDate,
    validFrom: nullableDate,
    validUntil: nullableDate,
    // 同上：负数与四位以上小数由服务端回 422 QUOTATION_PRICE_INVALID。
    taxIncludedPrice: z.number().optional(),
    remark: nullableText(500),
    fileIds: z.array(z.string().min(1)).max(10).optional(),
  })
  .refine(
    (body) =>
      body.sourceKey !== undefined ||
      body.supplierId !== undefined ||
      body.itemId !== undefined ||
      body.quoteMethod !== undefined ||
      body.quoteDate !== undefined ||
      body.validFrom !== undefined ||
      body.validUntil !== undefined ||
      body.taxIncludedPrice !== undefined ||
      body.remark !== undefined ||
      body.fileIds !== undefined,
    { message: 'At least one field is required.' },
  );

export const SupplierQuotationIdParam = z.object({ id });
