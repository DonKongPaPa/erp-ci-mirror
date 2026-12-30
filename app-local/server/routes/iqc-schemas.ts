import { z } from 'zod';

import { FileIdsSchema } from './schemas.js';

/** R-070 端点的 zod schema：数量规则留在服务层，这里只挡类型与长度。 */
const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const id = z.string().min(1).max(64);
/** 逗号分隔的状态多值；每一项都必须落在状态枚举里。 */
const statusList = z
  .string()
  .refine(
    (value) =>
      value
        .split(',')
        .every((part) =>
          (['pending', 'passed', 'partial', 'failed', 'void'] as const).includes(
            part as 'pending' | 'passed' | 'partial' | 'failed' | 'void',
          ),
        ),
    { message: 'status must be a comma-separated list of inspection statuses' },
  )
  .transform(
    (value) =>
      value.split(',') as (
        | 'pending'
        | 'passed'
        | 'partial'
        | 'failed'
        | 'void'
      )[],
  );
const inspectionTypeCode = z.enum(['full', 'sampling', 'exempt']);

/**
 * 收货、检验、合格三个数量必填：缺键或 null 留给服务层报 422 IQC_QTY_INVALID
 * 并带 { line, field }（zod 先回 400 的话说不清哪一行哪一项）。
 */
const requiredQty = z.number().nullable().optional().transform((value) => value ?? Number.NaN);
const lineInput = z.object({
  itemId: id,
  inspectionTypeCode,
  receivedQty: requiredQty,
  inspectionQty: requiredQty,
  qualifiedQty: requiredQty,
  samplingQty: z.number(),
  samplingQualifiedQty: z.number(),
  lossQty: z.number().optional(),
  retainedQty: z.number().optional(),
  note: z.string().max(500).nullable().optional(),
  workOrderOperationId: id.nullable().optional(),
  sourceLineId: id.nullable().optional(),
});
// R-117：OQC 与自由质检单沿用同一批端点，靠 scene 区分。
const scene = z.enum(['iqc', 'ipqc', 'fqc', 'oqc', 'free']);
// 业务判定码由服务层校验成 422 INSPECTION_VERDICT_INVALID，不在 zod 里先回 400。
const verdict = z.string().max(16);

export const InspectionListQuery = z.object({
  // R-071 检验侧条目 6（RS-IQC-007）：检验结果列表按完成状态筛，status 可传逗号
  // 分隔的多值（如 `passed,partial,failed`）；单值写法逐字不变，非法取值 400。
  status: statusList.optional(),
  scene: scene.optional(),
  workOrderId: id.optional(),
  purchaseOrderId: id.optional(),
  supplierId: id.optional(),
  inspectorUserId: id.optional(),
  from: day.optional(),
  to: day.optional(),
  q: z.string().min(1).max(128).optional(),
  page,
  pageSize,
});
export const ReceivableQuery = z.object({
  purchaseOrderId: id.optional(),
  q: z.string().min(1).max(128).optional(),
  page,
  pageSize,
});
/** R-070 加片二：仓管建完工入库单的 FQC 可入库窄读查询。 */
export const FqcReceivableQuery = z.object({
  workOrderId: id.optional(),
  q: z.string().min(1).max(128).optional(),
  page,
  pageSize,
});
/** 页面片新增：新建检验单时选采购订单行的窄读查询，授权仍走 inspectionOrders.view。 */
export const OrderOptionsQuery = z.object({
  q: z.string().min(1).max(128).optional(),
  // R-021 条目 11：采购订单详情的「检验」按钮按订单 id 预填；不带时行为逐字不变。
  purchaseOrderId: id.optional(),
  page,
  pageSize,
});
/** 新建检验单按场景选来源单据的三个窄读共用：只按单号搜，不收别的筛选。 */
export const SourceOptionsQuery = z.object({
  q: z.string().min(1).max(128).optional(),
  page,
  pageSize,
});
export const CreateInspectionBody = z.object({
  inspectionDate: day.nullable().optional(),
  scene: scene.optional(),
  sourceId: id.nullable().optional(),
  verdict: verdict.nullable().optional(),
  purchaseOrderId: id.nullable().optional(),
  inspectorUserId: id.nullable().optional(),
  remark: z.string().max(1000).optional(),
  fileIds: FileIdsSchema,
  lines: z.array(lineInput).default([]),
});
export const UpdateInspectionBody = z.object({
  inspectionDate: day.nullable().optional(),
  inspectorUserId: id.nullable().optional(),
  verdict: verdict.nullable().optional(),
  remark: z.string().max(1000).optional(),
  fileIds: FileIdsSchema,
  lines: z.array(lineInput).optional(),
});

/** GET /inspections/:id 回包追加的两段摘要；字段逐项列明，不带数量、金额、经办人、客户。 */
export const InspectionOperationRefSchema = z.object({
  id: z.string().max(64), stepNo: z.number().int(), name: z.string(),
});
export const InspectionReferenceSchema = z.object({
  stockDocId: z.string().max(64), docNo: z.string(), status: z.string(),
});
