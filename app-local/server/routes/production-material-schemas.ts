import { z } from 'zod';

/**
 * R-020 复刻波 3：领料、退料与可入库工单窄读的 zod schema。
 * 数量正负这类业务规则留在服务层（422 规则码），这里只挡类型与长度，
 * 免得授权之前先回 400。
 */
const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);
const optionalId = z.string().min(1).max(64).optional();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

export const DocListQuery = z.object({
  status: z.enum(['draft', 'posted', 'void']).optional(),
  workOrderId: optionalId,
  q: z.string().min(1).max(128).optional(),
  page,
  pageSize,
});

export const IssueLineBody = z.object({
  itemId: z.string().min(1).max(64),
  qty: z.number(),
  plannedQty: z.number().nullable().optional(),
  bomNodeId: optionalId.nullable(),
  warehouseId: optionalId.nullable(),
  batchNo: z.string().max(32).nullable().optional(),
  note: z.string().max(500).nullable().optional(),
});
export const CreateIssueBody = z.object({
  workOrderId: z.string().min(1).max(64),
  issueDate: day.nullable().optional(),
  warehouseId: z.string().min(1).max(64),
  remark: z.string().max(1000).optional(),
  lines: z.array(IssueLineBody),
});
export const UpdateIssueBody = CreateIssueBody.partial().passthrough();

export const ReturnLineBody = z.object({
  // 缺 issueLineId 是业务规则 422 RETURN_ISSUE_REQUIRED，不能让 zod 先回 400。
  issueLineId: z.string().min(1).max(64).optional(),
  qty: z.number(),
  itemId: optionalId.nullable(),
  note: z.string().max(500).nullable().optional(),
});
export const CreateReturnBody = z.object({
  workOrderId: z.string().min(1).max(64),
  returnDate: day.nullable().optional(),
  warehouseId: z.string().min(1).max(64),
  remark: z.string().max(1000).optional(),
  lines: z.array(ReturnLineBody),
});

export const ReceivableQuery = z.object({
  workOrderId: optionalId,
  q: z.string().min(1).max(128).optional(),
  page,
  pageSize,
});
