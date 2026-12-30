import { z } from 'zod';

/** R-080 一期第二片：四个端点的入参与出参形状。 */
export const CorrectionDetailSchema = z.object({
  field: z.string().min(1),
  before: z.unknown().optional(),
  after: z.unknown().optional(),
});

export const CreateCorrectionBody = z.object({
  docType: z.string().min(1),
  docId: z.string().min(1),
  // 非空由 recordOperation 的规则守，校验错误码要 OPLOG_REASON_REQUIRED。
  reason: z.string(),
  details: z.array(CorrectionDetailSchema).min(1),
});

export const WithdrawCorrectionBody = z.object({
  // 缺原因时不让 schema 抢先报 INVALID_INPUT：交给 recordOperation 的 withdraw 动作，
  // 统一回 400 OPLOG_REASON_REQUIRED。
  reason: z.string().optional().default(''),
});

export const CorrectionIdParam = z.object({
  id: z.string().min(1),
});

export const CorrectionListQuery = z.object({
  docType: z.string().optional(),
  docId: z.string().optional(),
  status: z.string().optional(),
  page: z.coerce.number().int().min(1).max(100).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

const CorrectionSchema = z.object({
  id: z.string(),
  docType: z.string().nullable(),
  docId: z.string().nullable(),
  docNo: z.string().nullable(),
  reason: z.string(),
  details: z.unknown(),
  status: z.string(),
  approvalId: z.string().nullable(),
  approvalStatus: z.string().nullable(),
  requestedBy: z.object({ id: z.string(), name: z.string() }),
  requestId: z.string(),
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
  appliedAt: z.string().nullable(),
});

export const CorrectionDetailResponse = z.object({ data: CorrectionSchema });

export const CorrectionListResponse = z.object({
  items: z.array(CorrectionSchema),
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
});
