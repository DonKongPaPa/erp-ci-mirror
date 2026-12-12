import { z } from 'zod';

/** RS-INV-029 / 030：两条只读端点的查询与回包形状。 */
const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);
const isoDate = z.string().datetime({ offset: true });
const agingTier = z.enum(['30', '60', '90', '180']);

export const BatchListQuery = z.object({
  itemId: z.string().min(1).max(64).optional(),
  warehouseId: z.string().min(1).max(64).optional(),
  batchNo: z.string().min(1).max(64).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  qty: z.coerce.number().nonnegative().optional(),
  page,
  pageSize,
});

export const SlowMovingListQuery = z.object({
  itemId: z.string().min(1).max(64).optional(),
  warehouseId: z.string().min(1).max(64).optional(),
  categoryId: z.string().min(1).max(64).optional(),
  qty: z.coerce.number().nonnegative().optional(),
  agingTier: agingTier.optional(),
  page,
  pageSize,
});

const balanceRow = z.object({
  itemId: z.string(),
  warehouseId: z.string(),
  batchNo: z.string(),
  qty: z.number(),
});
const paged = <T extends z.ZodTypeAny>(item: T) =>
  z.object({ items: z.array(item), total: z.number(), page: z.number(), pageSize: z.number() });

export const BatchListSchema = paged(balanceRow);
export const SlowMovingListSchema = paged(balanceRow.extend({
  lastOutboundAt: z.string().nullable(),
  idleDays: z.number().nullable(),
  agingTier: agingTier.nullable(),
}));
