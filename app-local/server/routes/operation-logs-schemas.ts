import { z } from 'zod';

/**
 * R-079 两个读端点的入参 / 出参 schema。出参只含设计的 OperationLog 键：
 * actor 只有 { actorId, actorName }，没有邮箱、手机、部门、工号、IP、设备。
 */
export const DocLogParam = z.object({
  docType: z.string().min(1),
  docId: z.string().min(1),
});

export const LogQuery = z.object({
  actorId: z.string().min(1).optional(),
  from: z.string().min(1).optional(),
  to: z.string().min(1).optional(),
  docType: z.string().min(1).optional(),
  action: z.string().min(1).optional(),
  page: z.coerce.number().int().min(1).max(100).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(20),
});

export const PageParam = z.object({
  page: z.coerce.number().int().min(1).max(100).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(20),
});

export const OperationLogSchema = z.object({
  id: z.string(),
  at: z.string(),
  actor: z.object({ actorId: z.string(), actorName: z.string() }),
  docType: z.string(),
  docId: z.string().nullable(),
  docNo: z.string().nullable(),
  action: z.string(),
  changeSummary: z.unknown().nullable(),
  reason: z.string().nullable(),
  requestId: z.string(),
});

export const OperationLogListSchema = z.object({
  items: z.array(OperationLogSchema),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
});
