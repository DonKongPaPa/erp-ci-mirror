import { z } from 'zod';

/** R-064 的请求与响应形状。Zod 只校验输入；响应由服务逐列拼好，不回多余列。 */
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const id = z.string().min(1).max(64);
const page = z.coerce.number().int().min(1).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);

export const ReviewStatus = z.enum(['draft', 'submitted', 'confirmed', 'void']);
export const Factor = z.enum(['man', 'machine', 'material', 'method', 'environment']);
export const ReviewLineInput = z.object({
  factor: Factor,
  // 五项齐不齐、结论空不空由服务层按 REVIEW_FACTORS_INCOMPLETE（422）判，先交给授权之后。
  conclusion: z.string().max(500),
  note: z.string().max(1000).optional(),
});

export const ReviewListQuery = z.object({
  // RS-PUR-023：待办共用 order-reviews；kind 缺省仍是销售，采购传 purchase。
  // salesOrderId 是两类单据共用的来源 id 列，不另开 purchaseOrderId 列。
  kind: z.enum(['sales', 'purchase']).optional(),
  salesOrderId: id.optional(),
  // RS-SAL-023：设计里的 pending 就是「已提交未确认」；沿用 R-064 的 submitted 状态，不扩状态机。
  status: z.enum(['draft', 'submitted', 'confirmed', 'void', 'pending'])
    .transform((value) => value === 'pending' ? 'submitted' : value).optional(),
  reviewerUserId: id.optional(),
  // mine=true 由端点注入当前用户标识；待办事项只读待我处理的评审。
  mine: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
  from: z.string().min(1).max(40).optional(),
  to: z.string().min(1).max(40).optional(),
  page,
  pageSize,
});

export const CreateReviewBody = z.object({
  // RS-PUR-023：kind=purchase 时 salesOrderId 装的是采购订单 id；老客户端不带 kind，默认 sales。
  kind: z.enum(['sales', 'purchase']).default('sales'),
  salesOrderId: id,
  reviewerUserId: id,
  lines: z.array(ReviewLineInput).max(5),
});

/** passthrough 才能看见空补丁；至少一项由 refine 拒绝，不靠服务层猜。 */
export const UpdateReviewBody = z.object({
  reviewerUserId: id.optional(),
  lines: z.array(ReviewLineInput).max(5).optional(),
}).passthrough().refine(
  (body) => Object.keys(body).some((key) => key === 'reviewerUserId' || key === 'lines'),
  { message: 'At least one field is required.' },
);

export const ConfirmDeliveryBody = z.object({
  confirmedDeliveryDate: day,
});

export const LedgerListQuery = z.object({
  q: z.string().min(1).max(128).optional(),
  customerId: id.optional(),
  projectCode: z.string().min(1).max(32).optional(),
  reviewStatus: z.enum(['pending', 'done']).optional(),
  overdue: z.enum(['true', 'false']).transform((value) => value === 'true').optional(),
  days: z.coerce.number().int().min(0).max(365).default(7),
  status: z.string().min(1).max(32).optional(),
  page,
  pageSize,
});

export const ReminderListQuery = z.object({
  // RS-HOM-008：sales 是默认，保持旧形状；purchase 行改用 purchaseOrderId / supplier。
  kind: z.enum(['sales', 'purchase']).default('sales'),
  scope: z.enum(['overdue', 'upcoming']).default('overdue'),
  days: z.coerce.number().int().min(0).max(365).default(7),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const PersonRef = z.object({ userId: z.string(), name: z.string() });
const CustomerRef = z.object({ id: z.string(), code: z.string(), name: z.string() });
const ReviewLine = z.object({
  id: z.string(), factor: Factor, conclusion: z.string(), note: z.string().nullable(),
});
const OrderReview = z.object({
  id: z.string(), salesOrderId: z.string(), status: ReviewStatus,
  // RS-PUR-023：列表/详情都回来源类型；老客户端按可选键处理，形状仍向后兼容。
  kind: z.enum(['sales', 'purchase']).optional(),
  reviewer: PersonRef,
  reviewedAt: z.string(),
  confirmedDeliveryDate: z.string().nullable(),
  confirmedAt: z.string().nullable(),
  createdAt: z.string(), updatedAt: z.string(),
  lines: z.array(ReviewLine).optional(),
  salesOrder: z.object({
    id: z.string(), orderNo: z.string(), orderDate: z.string(), status: z.string(),
  }).nullable().optional(),
});
const LedgerSegment = z.object({
  status: z.string().nullable(), qty: z.number().nullable(), total: z.number().nullable(),
});
const ShippingSegment = LedgerSegment.extend({
  shippedQty: z.number(), returnedQty: z.number(), netShippedQty: z.number(),
});
const LedgerRow = z.object({
  salesOrderId: z.string(), orderNo: z.string(), orderDate: z.string(), status: z.string(),
  customer: CustomerRef.nullable(),
  projectCode: z.string().nullable(), projectLabel: z.string().nullable(),
  handler: PersonRef.nullable(),
  baselineDate: z.string().nullable(),
  review: LedgerSegment.extend({
    confirmedDeliveryDate: z.string().nullable(), reviewer: PersonRef.nullable(),
  }),
  purchase: LedgerSegment, production: LedgerSegment, receipt: LedgerSegment,
  shipping: ShippingSegment, payment: LedgerSegment,
  overdue: z.boolean(), overdueDays: z.number().nullable(), upcoming: z.boolean(),
});
const ReminderRow = z.object({
  salesOrderId: z.string().optional(), purchaseOrderId: z.string().optional(),
  orderNo: z.string(), customer: CustomerRef.nullable().optional(),
  supplier: z.string().nullable().optional(),
  baselineDate: z.string(), overdueDays: z.number(), scope: z.enum(['overdue', 'upcoming']),
});

const paged = <T extends z.ZodTypeAny>(item: T) =>
  z.object({
    items: z.array(item), total: z.number(), page: z.number(), pageSize: z.number(),
  });

export const ReviewListSchema = paged(OrderReview);
export const OrderReviewSchema = OrderReview;
export const LedgerListSchema = paged(LedgerRow);
export const ReminderListSchema = z.object({
  items: z.array(ReminderRow), total: z.number(),
});
