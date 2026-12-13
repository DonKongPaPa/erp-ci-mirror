import { z } from 'zod';

/**
 * R-086 第 8 条：销售流程阶段、员工目标与目标完成情况的请求与响应形状。
 * 金额列在响应 schema 里是可选的：没有 viewPrice 时路由整个键都不回。
 */
const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);
const id = z.string().min(1).max(64);
const period = z.enum(['month', 'quarter']);
const periodKey = z.string().trim().regex(/^(\d{4}-(0[1-9]|1[0-2])|\d{4}-[1-4])$/u);

export const FlowStageSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  sort: z.number(),
  status: z.enum(['active', 'inactive']),
  updatedAt: z.string(),
});

export const FlowStageListSchema = z.object({
  items: z.array(FlowStageSchema),
});

export const FlowStageListQuery = z.object({
  status: z.enum(['active', 'inactive']).optional(),
});

export const CreateFlowStageBody = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(64),
  sort: z.number().int().min(0).max(1000).optional(),
});

export const FlowStageIdParam = z.object({ id });

export const UpdateFlowStageBody = z
  .object({
    name: z.string().trim().min(1).max(64).optional(),
    sort: z.number().int().min(0).max(1000).optional(),
    status: z.enum(['active', 'inactive']).optional(),
  })
  .refine(
    (value) =>
      value.name !== undefined ||
      value.sort !== undefined ||
      value.status !== undefined,
    { message: 'at least one field is required' },
  );

/** 人员只回标识与姓名，不回邮箱手机号。 */
export const PersonRefSchema = z.object({
  userId: z.string(),
  name: z.string().nullable(),
  departmentId: z.string().nullable(),
  departmentName: z.string().nullable(),
});

export const TargetViewSchema = z.object({
  id: z.string(),
  userId: z.string(),
  period,
  periodKey: z.string(),
  targetAmount: z.number().optional(),
  targetQty: z.number(),
  user: PersonRefSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const TargetListQuery = z.object({
  period: period.optional(),
  periodKey: z.string().trim().max(16).optional(),
  userId: id.optional(),
  page,
  pageSize,
});

export const TargetPageSchema = z.object({
  items: z.array(TargetViewSchema),
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
});

export const CreateTargetBody = z.object({
  userId: id,
  period,
  periodKey,
  targetAmount: z.number().min(0),
  targetQty: z.number().min(0).optional(),
});

export const UpdateTargetBody = z
  .object({
    targetAmount: z.number().min(0).optional(),
    targetQty: z.number().min(0).optional(),
  })
  .refine(
    (value) => value.targetAmount !== undefined || value.targetQty !== undefined,
    { message: 'at least one field is required' },
  );

export const TargetIdParam = z.object({ id });

export const ProgressQuery = z.object({
  period: period.optional(),
  periodKey: z.string().trim().max(16).optional(),
  userId: id.optional(),
});

export const ProgressViewSchema = z.object({
  targetId: z.string(),
  userId: z.string(),
  user: PersonRefSchema.nullable(),
  period,
  periodKey: z.string(),
  targetAmount: z.number().optional(),
  actualAmount: z.number().optional(),
  actualQty: z.number(),
  completionRate: z.number().nullable(),
  updatedAt: z.string(),
});

export const ProgressListSchema = z.object({
  items: z.array(ProgressViewSchema),
});
