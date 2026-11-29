import { z } from 'zod';

const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);
const id = z.string().min(1).max(64);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const status = z.enum(['draft', 'issued', 'completed', 'void']);
const line = z.object({
  itemId: id,
  batchNo: z.string().max(64).optional(),
  productionDate: date.nullable().optional(),
  expiryDate: date.nullable().optional(),
  // 数量下限交给服务层守，超出时回 422 OUTSOURCE_QTY_INVALID（不是 schema 的 400）。
  qty: z.number(),
  note: z.string().max(500).nullable().optional(),
});
const item = z.object({
  id: z.string(), code: z.string(), name: z.string(),
  itemType: z.string(), unitCode: z.string(),
});
const lineOut = z.object({
  id: z.string(), orderId: z.string(), itemId: z.string(), batchNo: z.string(),
  productionDate: z.string().nullable(), expiryDate: z.string().nullable(),
  qty: z.number(), note: z.string().nullable(), item,
});
const ref = z.object({ id: z.string(), name: z.string() });
const partner = z.object({ id: z.string(), code: z.string(), name: z.string() });

export const OutsourceListQuery = z.object({
  status: status.optional(),
  partnerId: id.optional(),
  from: date.optional(),
  to: date.optional(),
  page,
  pageSize,
});
export const CreateOutsourceBody = z.object({
  recordDate: date,
  sourceWarehouseId: id,
  targetWarehouseId: id,
  partnerId: id,
  processingFee: z.number().nonnegative().nullable().optional(),
  remark: z.string().max(1000).optional(),
  productLines: z.array(line).max(200),
  materialLines: z.array(line).max(200),
});
export const UpdateOutsourceBody = z.object({
  recordDate: date.optional(),
  sourceWarehouseId: id.optional(),
  targetWarehouseId: id.optional(),
  partnerId: id.optional(),
  processingFee: z.number().nonnegative().nullable().optional(),
  remark: z.string().max(1000).optional(),
  productLines: z.array(line).max(200).optional(),
  materialLines: z.array(line).max(200).optional(),
});

export const OutsourceSchema = z.object({
  id: z.string(), docNo: z.string(), recordDate: z.string(),
  sourceWarehouseId: z.string(), targetWarehouseId: z.string(), partnerId: z.string(),
  status, remark: z.string(), createdAt: z.string(), updatedAt: z.string(),
  partner, sourceWarehouse: ref, targetWarehouse: ref,
  productLines: z.array(lineOut), materialLines: z.array(lineOut),
  processingFee: z.number().nullable().optional(),
});
export const OutsourceListSchema = z.object({
  items: z.array(OutsourceSchema), total: z.number(), page: z.number(), pageSize: z.number(),
});
