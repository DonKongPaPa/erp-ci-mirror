import { z } from 'zod';

/** R-019 波 3 加片二：缺料查询的请求与响应形状。列表不带 products / lines。 */

const shortageDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const shortageId = z.string().min(1).max(64);
const positiveQty = z.number().refine((value) => Number.isFinite(value) && value > 0);

/** 恰好五列；两个基准价由 items 上的动作锁管，这里不收也不回。 */
const ItemSummary = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  spec: z.string().nullable(),
  unitCode: z.string(),
});

export const ShortageStatusSchema = z.enum(['draft', 'converted', 'void']);

export const ProductViewSchema = z.object({
  id: z.string(),
  productId: z.string(),
  sets: z.number(),
  lockedBomId: z.string(),
  lockedBomVersion: z.string(),
  item: ItemSummary,
});

export const LineViewSchema = z.object({
  id: z.string(),
  productRowId: z.string(),
  itemId: z.string(),
  sets: z.number(),
  demandQty: z.number(),
  onHandQty: z.number(),
  shortageQty: z.number(),
  selected: z.boolean(),
  purchaseRequestId: z.string().nullable(),
  item: ItemSummary,
});

const Summary = z.object({
  id: z.string(),
  docNo: z.string(),
  queryDate: z.string(),
  status: ShortageStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export const ShortageSummarySchema = Summary;
export const ShortageViewSchema = Summary.extend({
  products: z.array(ProductViewSchema),
  lines: z.array(LineViewSchema),
});
export const ShortageListSchema = z.object({
  items: z.array(Summary),
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
});
export const ConvertResultSchema = z.object({
  shortageQueryId: z.string(),
  purchaseRequestIds: z.array(z.string()),
});

export const ShortageListQuery = z.object({
  status: ShortageStatusSchema.optional(),
  from: shortageDate.optional(),
  to: shortageDate.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type ShortageListQueryInput = z.infer<typeof ShortageListQuery>;

export const ShortageIdParam = z.object({ id: shortageId });

/**
 * 20 行上限不在 zod 里拦：超限要回业务规则码 422 SHORTAGE_TOO_MANY_PRODUCTS，
 * 在 zod 里 .max(20) 会变成 400，违反契约；交给服务层判。
 */
export const CreateShortageBody = z.object({
  queryDate: shortageDate.optional(),
  products: z.array(z.object({
    productId: shortageId,
    sets: positiveQty,
  })),
});
export type CreateShortageBodyInput = z.infer<typeof CreateShortageBody>;

/** id 是详情里读到的成品行标识：给了就沿用，没给就是新行；全量重算在服务端做。 */
export const UpdateShortageBody = z.object({
  products: z.array(z.object({
    id: shortageId.optional(),
    productId: shortageId,
    sets: positiveQty,
  })).optional(),
  selectedLineIds: z.array(shortageId).optional(),
});
export type UpdateShortageBodyInput = z.infer<typeof UpdateShortageBody>;

export const ConvertShortageBody = z.object({
  departmentId: shortageId,
});
export type ConvertShortageBodyInput = z.infer<typeof ConvertShortageBody>;
