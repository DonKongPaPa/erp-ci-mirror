import { z } from 'zod';

/**
 * R-091：查询串一律先收成字符串，维度、日期、分页的规则码由路由在授权之后判。
 * 不能让 zod 先把非法值挡掉 —— 无动作的角色必须拿 403 而不是 400。
 */
const text = z.string().max(128).optional();
const pageText = z.string().max(64).optional();

export const BoardQuery = z.object({
  status: text, workCenterId: text, salesOrderId: text,
  from: text, to: text, page: pageText, pageSize: pageText,
});
export const StatQuery = z.object({
  dimension: text, from: text, to: text, workCenterId: text,
  page: pageText, pageSize: pageText,
});

export const productSchema = z.object({
  id: z.string(), code: z.string(), name: z.string(),
  spec: z.string().nullable(), unitCode: z.string(),
});

export const BoardRowSchema = z.object({
  workOrderId: z.string(), docNo: z.string(), product: productSchema,
  salesOrderNo: z.string().nullable(),
  status: z.string(), planQty: z.number(), goodQty: z.number(), badQty: z.number(),
  progressPct: z.number(), workCenterName: z.string().nullable(),
});
export const StatRowSchema = z.object({
  key: z.string(), label: z.string(),
  outputQty: z.number(), goodQty: z.number(), badQty: z.number(),
  goodRate: z.number(), hours: z.number(),
});

/** 全量合计：只含数量，不带金额、客户与人员。 */
export const BoardTotalsSchema = z.object({
  planQty: z.number(), goodQty: z.number(), badQty: z.number(), orders: z.number(),
});
export const BoardListSchema = z.object({
  items: z.array(BoardRowSchema), total: z.number(),
  page: z.number(), pageSize: z.number(), totals: BoardTotalsSchema,
});
export const StatListSchema = z.object({
  items: z.array(StatRowSchema), total: z.number(),
  page: z.number(), pageSize: z.number(),
});
