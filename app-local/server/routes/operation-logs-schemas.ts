import { z } from 'zod';

import { parseOperationLogTimeBound } from '../providers/operation-logs.js';

/**
 * R-079 两个读端点的入参 / 出参 schema。出参只含设计的 OperationLog 键：
 * actor 只有 { actorId, actorName }，没有邮箱、手机、部门、工号、IP、设备。
 */
export const DocLogParam = z.object({
  docType: z.string().min(1),
  docId: z.string().min(1),
});

const TimeBound = z
  .string()
  .min(1)
  .refine((value) => parseOperationLogTimeBound(value) !== undefined, {
    message: 'Expected YYYY-MM-DD or an ISO instant with a time zone offset, precise to the second.',
  });

export const LogQuery = z
  .object({
    actorId: z.string().min(1).optional(),
    from: TimeBound.optional(),
    to: TimeBound.optional(),
    docType: z.string().min(1).optional(),
    action: z.string().min(1).optional(),
    q: z.string().trim().min(1).max(100).optional(),
    order: z.enum(['asc', 'desc']).optional(),
    // page / pageSize 仍由路由的 pageOf 校验，保留 OPLOG_PAGE_INVALID 规则码。
    page: z.unknown().optional(),
    pageSize: z.unknown().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.from === undefined || value.to === undefined) return;
    const from = parseOperationLogTimeBound(value.from);
    const to = parseOperationLogTimeBound(value.to);
    if (from === undefined || to === undefined) return;
    if (from.startMs > to.startMs) {
      ctx.addIssue({
        code: 'custom',
        path: ['from'],
        message: 'from must not be later than to.',
      });
    }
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

export const OperationLogOptionsSchema = z.object({
  docTypes: z.array(z.string()),
  actions: z.array(z.string()),
});
