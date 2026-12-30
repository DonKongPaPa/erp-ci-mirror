import { z } from 'zod';

import { DEFECT_CATEGORIES } from '../providers/quality-screening.js';

/** R-026 第二片：反馈单的业务单据类型固定枚举（只存码，展示走词条）。 */
export const FEEDBACK_BIZ_DOC_TYPES = [
  'sales_order',
  'purchase_order',
  'receivable_recon',
  'sales_return',
  'other',
] as const;

const feedbackBizDocType = z.enum(FEEDBACK_BIZ_DOC_TYPES);
/** 单号去首尾空格、长度不超过 64；选填。 */
const feedbackBizDocNo = z.string().trim().min(1).max(64);

export const IngestMessageBody = z.object({
  channel: z.enum(['web', 'proxy', 'wechat']),
  // 空串在 schema 层就拒；设计里「空的两条可并存」指归一后的 NULL。
  externalId: z.string().min(1).max(128).optional(),
  senderName: z.string().max(128).optional(),
  senderContact: z.string().max(128).optional(),
  // R-001 S4：群内标识。群 id 供查 fqcWechatGroups；缺省时从 externalId 的
  // `wt:<读群号>:<群id>:<serverId>` 里取，不改投递契约的既有字段。
  senderGroupId: z.string().max(128).optional(),
  groupExternalId: z.string().min(1).max(128).optional(),
  content: z.string().min(1).max(8000),
  contentType: z.enum(['text', 'image', 'file', 'mixed']).default('text'),
  // 带 `Z` 或带偏移的时间都接受；写入列前统一换算成服务器本地墙钟（见 routes/quality.ts）。
  receivedAt: z.string().datetime({ offset: true }).optional(),
  // R-026：投递契约多出的可选字段，上报与人工入口同形。
  customerName: z.string().min(1).max(128).optional(),
  productName: z.string().min(1).max(128).optional(),
  model: z.string().min(1).max(128).optional(),
  batchNo: z.string().min(1).max(64).optional(),
  // R-026 第二片：业务单据类型与业务单号，都选填。
  bizDocType: feedbackBizDocType.optional(),
  bizDocNo: feedbackBizDocNo.optional(),
  // 与网页入口同一个上限；端点在校验器之前把它映射成 TOO_MANY_ATTACHMENTS。
  attachmentIds: z.array(z.string().min(1)).max(10).optional(),
});

export type IngestMessageInput = z.infer<typeof IngestMessageBody>;

/** 可改的文本字段：不带键是不动，`null` 是清掉，空串是 400。 */
const nullableText = (max: number) =>
  z.union([z.string().min(1).max(max), z.null()]).optional();

/**
 * R-026 新建反馈的请求体。
 *
 * 只收表单字段；`ownerId`、`status`、丢弃三列等由服务端决定，请求体里带了也由
 * z.object 的默认行为剥掉，不在入库值里出现。附件个数在端点里判，才能给
 * `TOO_MANY_ATTACHMENTS` 这个原因码。
 */
export const CreateFeedbackBody = z.object({
  channel: z.enum(['web', 'proxy', 'wechat']).default('web'),
  customerName: nullableText(128),
  senderName: nullableText(128),
  senderContact: nullableText(128),
  productName: nullableText(128),
  model: nullableText(128),
  batchNo: nullableText(64),
  bizDocType: z.union([feedbackBizDocType, z.null()]).optional(),
  bizDocNo: z.union([feedbackBizDocNo, z.null()]).optional(),
  content: z.string().min(1).max(8000),
  attachmentIds: z.array(z.string().min(1)).optional(),
});

export type CreateFeedbackInput = z.infer<typeof CreateFeedbackBody>;

/** 改字段：至少带一个键；一个都不带是 400 `EMPTY_UPDATE`（在端点里判原因码）。 */
export const UpdateFeedbackBody = z.object({
  customerName: nullableText(128),
  productName: nullableText(128),
  model: nullableText(128),
  batchNo: nullableText(64),
  bizDocType: z.union([feedbackBizDocType, z.null()]).optional(),
  bizDocNo: z.union([feedbackBizDocNo, z.null()]).optional(),
  note: nullableText(2000),
  attachmentIds: z.array(z.string().min(1)).max(10).optional(),
  /**
   * 客户端加载表单时读到的附件标识（照仓库里的 `expectedRevision` 命名）。
   * 带了就按集合与库里现值比对，不一致回 409 `FEEDBACK_CONFLICT`；不带就不比对。
   */
  expectedAttachmentIds: z.array(z.string().min(1)).max(10).optional(),
});

export type UpdateFeedbackInput = z.infer<typeof UpdateFeedbackBody>;

/** 丢弃的原因，逐项列在声明里。 */
export const DiscardFeedbackBody = z.object({
  reason: z.enum(['not-defect', 'duplicate', 'other']),
});

export type DiscardFeedbackInput = z.infer<typeof DiscardFeedbackBody>;

/**
 * 开关只认两个字面量：`z.coerce.boolean()` 会把 `'false'`、`'0'`、任意字符串都判成真，
 * 与设计「只有 true 生效」相反。转布尔后再交给端点判断。
 */
const switchBoolean = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true');

/** 全部列表的查询参数。`pending` 与 `overdue` 只有 true 生效。 */
export const ListFeedbackQuery = z.object({
  status: z.enum(['open', 'discarded']).optional(),
  channel: z.string().min(1).max(32).optional(),
  pending: switchBoolean.optional(),
  overdue: switchBoolean.optional(),
  createdBefore: z.string().datetime({ offset: true }).optional(),
  createdAfter: z.string().datetime({ offset: true }).optional(),
  q: z.string().min(1).max(64).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type ListFeedbackQueryInput = z.infer<typeof ListFeedbackQuery>;

/** 「我的反馈」的进度筛选：待复核 / 处理中 / 已关闭；不带是全部。 */
const FeedbackProgressFilterSchema = z.enum([
  'pending-review',
  'in-progress',
  'closed',
]);

/** 「我的反馈」按状态、进度与分页筛。 */
export const MineFeedbackQuery = z.object({
  status: z.enum(['open', 'discarded']).optional(),
  progress: FeedbackProgressFilterSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type MineFeedbackQueryInput = z.infer<typeof MineFeedbackQuery>;

/** R-003：初筛结论只有三个取值，改名前的 `auto` 已由迁移改成 `suggested`。 */
const ScreeningOutcomeSchema = z.enum(['suggested', 'needs-review', 'reviewed']);

/** 维护行里带出的初筛八列；列表里没有 `evidence` 等依据列。 */
const ScreenShotSchema = z.object({
  id: z.string(),
  messageId: z.string(),
  category: z.string().nullable(),
  severity: z.string().nullable(),
  suggestedOwner: z.string().nullable(),
  summary: z.string().nullable(),
  confidence: z.string().nullable(),
  outcome: ScreeningOutcomeSchema,
});

/**
 * 提交人看到的进度：初筛只回结论、一句话说明与时间（没有 evidence 等完整推理），
 * 工单只回单号、状态、经办人姓名与处理结论、关闭时间；没有初筛或工单时为空。
 */
const FeedbackProgressScreeningSchema = z.object({
  outcome: ScreeningOutcomeSchema,
  summary: z.string().nullable(),
  createdAt: z.string(),
});

const FeedbackProgressTicketSchema = z.object({
  code: z.string(),
  state: z.string(),
  assigneeName: z.string().nullable(),
  resolution: z.string().nullable(),
  closedAt: z.string().nullable(),
});

export const FeedbackProgressSchema = z.object({
  status: z.enum(['open', 'discarded']),
  stage: z.enum(['needs-review', 'dispatched', 'discarded']).nullable(),
  screening: FeedbackProgressScreeningSchema.nullable(),
  ticket: FeedbackProgressTicketSchema.nullable(),
});

/** 一行反馈。`note` 与 `discardedBy` 只在「维护反馈单」的返回里有；`progress` 只在「我的反馈」里有。 */
export const FeedbackSchema = z.object({
  id: z.string(),
  channel: z.string(),
  externalId: z.string().nullable(),
  senderName: z.string().nullable(),
  senderContact: z.string().nullable(),
  senderGroupId: z.string().nullable(),
  content: z.string(),
  rawContentType: z.string(),
  receivedAt: z.string(),
  status: z.enum(['open', 'discarded']),
  customerName: z.string().nullable(),
  productName: z.string().nullable(),
  model: z.string().nullable(),
  batchNo: z.string().nullable(),
  bizDocType: z.string().nullable(),
  bizDocNo: z.string().nullable(),
  attachmentIds: z.array(z.string()).nullable(),
  ownerId: z.string().nullable(),
  discardedAt: z.string().nullable(),
  discardReason: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  note: z.string().nullable().optional(),
  discardedBy: z.string().nullable().optional(),
  submitterName: z.string().nullable(),
  attachments: z.array(
    z.object({
      id: z.string(),
      filename: z.string(),
      mimeType: z.string(),
      size: z.number(),
      url: z.string(),
    }),
  ),
  canEdit: z.boolean(),
  canDiscard: z.boolean(),
  screening: ScreenShotSchema.optional(),
  ticket: z
    .object({ id: z.string(), code: z.string(), state: z.string() })
    .nullable()
    .optional(),
  progress: FeedbackProgressSchema.optional(),
});

/** R-026 S4：上传附件成功只回标识与服务端探测出的元数据，不回任何地址。 */
export const FeedbackFileSchema = z.object({
  id: z.string(),
  // R-001 S3：机器上传契约用 attachmentId 引用同一个标识；保留 id 供既有页面与 R-026 用例。
  attachmentId: z.string(),
  filename: z.string(),
  mimeType: z.string(),
  size: z.number(),
});

export const MessageSchema = z.object({
  id: z.string(),
  channel: z.string(),
  externalId: z.string().nullable(),
  senderName: z.string().nullable(),
  senderContact: z.string().nullable(),
  senderGroupId: z.string().nullable(),
  content: z.string(),
  rawContentType: z.string(),
  receivedAt: z.string(),
  status: z.string(),
  bizDocType: z.string().nullable(),
  bizDocNo: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/** 确认记录的一行（R-002）。只追加；`kind` 本条只有 confirm。 */
export const ScreeningReviewSchema = z.object({
  id: z.string(),
  screeningId: z.string(),
  kind: z.string(),
  category: z.string(),
  severity: z.string(),
  departmentId: z.string().nullable(),
  actorId: z.string(),
  /** 经 PeopleQueryService 解析出的姓名；解析不到是中性占位，不回邮箱、手机号。 */
  actorName: z.string(),
  createdAt: z.string(),
});

/**
 * 初筛的一行。R-002 加六个出处列与 `reviewId`；模型版草稿的值也在这张表上
 * （类别、严重度、建议责任方、摘要、置信度、evidence、modelName）。
 *
 * `review` 是可选的：投递响应不带这行；列表已确认的行随行带最近一次确认记录，
 * 没确认或读不到确认记录时是 `null`。确认端点必带刚写下的那一行。
 */
export const ScreeningSchema = z.object({
  id: z.string(),
  messageId: z.string(),
  category: z.string().nullable(),
  severity: z.string().nullable(),
  suggestedOwner: z.string().nullable(),
  summary: z.string().nullable(),
  confidence: z.string().nullable(),
  evidence: z.unknown().nullable(),
  modelName: z.string().nullable(),
  engine: z.string(),
  promptVersion: z.string().nullable(),
  degraded: z.boolean(),
  degradeReason: z.string().nullable(),
  knowledgeRefs: z.array(z.string()).nullable(),
  redacted: z.boolean(),
  reviewId: z.string().nullable(),
  outcome: ScreeningOutcomeSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  review: ScreeningReviewSchema.nullable().optional(),
});

/**
 * 初筛列表的一行。
 *
 * `canReview` 只表示这一行的状态：是「待人工复核」就为真。调用的人有没有处理权限
 * 不在这里判 —— 那要在同一个请求里再授权一次。前端把 `canReview` 与 `useCan` 合起来
 * 决定「确认初筛」显不显示。`review` 随行带最近一次确认（或 null），刷新后仍可见。
 */
export const ScreeningListItemSchema = ScreeningSchema.extend({
  canReview: z.boolean(),
  review: ScreeningReviewSchema.nullable(),
});

/** 确认端点的响应：仍是初筛那一行，多出刚写的确认记录。 */
export const ScreeningReviewResultSchema = ScreeningSchema.extend({
  review: ScreeningReviewSchema,
});

export const TicketSchema = z.object({
  id: z.string(),
  code: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  sourceMessageId: z.string().nullable(),
  screeningId: z.string().nullable(),
  category: z.string().nullable(),
  severity: z.string(),
  departmentId: z.string().nullable(),
  departmentTitle: z.string().nullable(),
  assigneeId: z.string().nullable(),
  assigneeName: z.string().nullable(),
  state: z.string(),
  closedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  statusChangedAt: z.string().nullable(),
  lifecycleVersion: z.number().int(),
  lifecycleDefinition: z.string().nullable(),
  reopenCount: z.number().int(),
  createdBy: z.string().nullable(),
  resolution: z.string().nullable(),
  /** 服务端按这一行的状态与调用者算好；只持「查看」时每行都是空数组。 */
  canTransition: z.array(z.string()),
});

export const ListTicketsQuery = z.object({
  state: z.string().optional(),
  departmentId: z.string().optional(),
  assigneeId: z.string().optional(),
  /** 只匹配工单的编号与标题，不匹配描述（客户的正文）。 */
  q: z.string().min(1).max(128).refine((value) => value.trim().length > 0).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

/**
 * R-003：质量工单来源单据查询。类型只认设计列出的三种；单号精确匹配、去首尾空格、
 * 长度不超过 64。采购订单本片不做查询。
 */
export const TicketSourceDocQuery = z.object({
  type: z.enum(['sales_order', 'receivable_recon', 'sales_return']),
  no: z.string().trim().min(1).max(64),
});

export const TicketSourceDocOrderLineSchema = z.object({
  itemCode: z.string(),
  itemName: z.string(),
  qty: z.number(),
  shippedQty: z.number(),
  returnedQty: z.number(),
});
export const TicketSourceDocReturnLineSchema = z.object({
  itemCode: z.string(),
  itemName: z.string(),
  returnQty: z.number(),
});
export const TicketSourceDocSchema = z.union([
  z.object({
    type: z.literal('sales_order'),
    docNo: z.string(),
    orderDate: z.string(),
    status: z.string(),
    customerName: z.string().nullable(),
    lines: z.array(TicketSourceDocOrderLineSchema),
  }),
  z.object({
    type: z.literal('receivable_recon'),
    docNo: z.string(),
    reconDate: z.string(),
    status: z.string(),
    customerName: z.string().nullable(),
    outDocNos: z.array(z.string()),
    returnDocNos: z.array(z.string()),
  }),
  z.object({
    type: z.literal('sales_return'),
    docNo: z.string(),
    returnDate: z.string(),
    status: z.string(),
    customerName: z.string().nullable(),
    lines: z.array(TicketSourceDocReturnLineSchema),
  }),
]);

/** 详情：工单一行 + 确认记录 + 流转历史 + 算好的按钮。 */
export const TicketDetailSchema = z.object({
  ticket: TicketSchema,
  reviews: z.array(z.unknown()),
  transitions: z.array(z.unknown()),
});

/**
 * 帮手的一行：编号、标题、类别、严重度、处理说明、关闭时间。
 * 刻意不含 description / sourceMessageId / senderName / senderContact。
 */
export const TicketAssistRowSchema = z.object({
  id: z.string(),
  code: z.string(),
  title: z.string(),
  category: z.string().nullable(),
  severity: z.string(),
  resolution: z.string().nullable(),
  closedAt: z.string().nullable(),
});

/** 开关关着或没有模型时 suggestion 是空形状，engine 是 none。 */
export const TicketAssistSchema = z.object({
  similar: z.array(TicketAssistRowSchema),
  suggestion: z.object({ text: z.string(), source: z.string().nullable() }),
  engine: z.enum(['none', 'model']),
});

/** 窄端点：只回在用部门的标识与名称，不回负责人、成员或其他部门信息。 */
export const TicketDepartmentsSchema = z.object({
  data: z.array(z.object({ id: z.string(), title: z.string() })),
});

/** 派单规则整体替换：空数组表示清空；departmentId 可为 null（还没配）。 */
export const ReplaceRoutingRulesBody = z.object({
  rules: z
    .array(
      z.object({
        category: z.enum(DEFECT_CATEGORIES),
        departmentId: z.string().min(1).max(64).nullable(),
      }),
    )
    .max(64),
});

/**
 * R-003 流转：`name` 是五个转移之一，`input` 是转移自己的字段（解决说明、重开
 * 原因、转派的新部门与经办人）。真正的规则在 lifecycle 的守卫里，客户端传什么
 * 都不算数；这里只做形状校验。
 */
export const FireTransitionBody = z.object({
  name: z.enum(['accept', 'resolve', 'close', 'reopen', 'reassign']),
  input: z.record(z.string(), z.unknown()).optional(),
});

/** R-003 改经办人：`assigneeId` 可传空串以外的值或 null（清空），不换部门。 */
export const SetAssigneeBody = z.strictObject({
  assigneeId: z.union([z.string().min(1).max(64), z.null()]),
});

/**
 * R-003 搜同事：`departmentId` 与关键字都必填，关键字 1–64 字符。空串在 schema
 * 层就回 400；只回三列（标识、姓名、用户名），没有邮箱或手机号。
 */
export const TicketCandidatesQuery = z
  .object({
    departmentId: z.string().min(1).max(64),
    // 纯空格不能当成「关键字」列出整个部门的成员（审计 B4）。
    q: z.string().min(1).max(64).refine((value) => value.trim().length > 0),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(20),
  });

export const TicketCandidateSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  username: z.string().nullable(),
});

/**
 * 投递 201 的一行消息：验收 9 起比 `/quality/messages` 的十一列多出五个表单列；
 * R-026 第二片再加业务单据类型与业务单号（`MessageSchema` 也带这两列）。
 * `MessageSchema` 仍给按「查看」取行的列表端点用，两者不要混。
 * `ownerId` 机器入口不带，给了也不回；schema 允许它缺席。
 */
export const IngestResultMessageSchema = MessageSchema.extend({
  customerName: z.string().nullable(),
  productName: z.string().nullable(),
  model: z.string().nullable(),
  batchNo: z.string().nullable(),
  attachmentIds: z.array(z.string()).nullable(),
  ownerId: z.string().nullable().optional(),
});

export const IngestResultSchema = z.object({
  message: IngestResultMessageSchema,
  screening: ScreeningSchema,
});

/**
 * 人工确认的请求体（R-002）：只带人确认成的值，缺省时用草稿里的值。
 *
 * `ownerDepartment` 改成 `departmentId`：确认成的责任部门是 R-012 的部门标识，
 * 与工单上那个由规则/模型给出的路由键 `suggestedOwner` 不是一回事。草稿不再被改写，
 * 所以这里的值只进确认记录，不进初筛行。
 */
export const ApproveScreeningBody = z.object({
  category: z.enum(DEFECT_CATEGORIES).optional(),
  severity: z.enum(['critical', 'major', 'minor', 'info']).optional(),
  departmentId: z.string().min(1).max(64).optional(),
});

/**
 * R-003 派单的请求体。四个值都可缺省：类别、严重度、责任部门按请求 →
 * 最近一次确认记录 → 草稿／派单规则的顺序取（见 R-003「派单」），经办人只取请求。
 * 空串在 schema 层就挡掉，不给「空部门」落库的机会。
 */
export const DispatchScreeningBody = z.object({
  category: z.enum(DEFECT_CATEGORIES).optional(),
  severity: z.enum(['critical', 'major', 'minor', 'info']).optional(),
  departmentId: z.string().min(1).max(64).optional(),
  assigneeId: z.string().min(1).max(64).optional(),
});

/** 派单 201 回的新建工单一行；状态与 lifecycle 的三列由服务端写，请求碰不到。 */
export const DispatchedTicketSchema = z.object({
  id: z.string(),
  code: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  sourceMessageId: z.string().nullable(),
  screeningId: z.string().nullable(),
  category: z.string().nullable(),
  severity: z.string(),
  departmentId: z.string().nullable(),
  createdBy: z.string().nullable(),
  assigneeId: z.string().nullable(),
  state: z.string(),
  closedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  statusChangedAt: z.string().nullable(),
  lifecycleVersion: z.number().int(),
  lifecycleDefinition: z.string().nullable(),
  reopenCount: z.number().int(),
  /** 这次派单刚写的确认记录，形状与确认端点的 review 一致（含 actorName）。 */
  review: ScreeningReviewSchema,
});

/**
 * 代填效果（R-002）的查询与返回。
 *
 * `from`、`to` 必填，两端都有时才准；区间落在初筛的 `createdAt` 上。返回只有汇总的
 * 数字：各引擎的条数、没跑或回落的原因分布、草稿与确认在类别和严重度上的一致与
 * 不一致、脱敏的条数。没有任何消息正文、发件人姓名与联系方式。
 */
export const DraftingStatsQuery = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
});

const CountPairSchema = z.object({
  matched: z.number().int(),
  mismatched: z.number().int(),
});

export const DraftingStatsSchema = z.object({
  from: z.string(),
  to: z.string(),
  total: z.number().int(),
  engines: z.object({
    rules: z.number().int(),
    model: z.number().int(),
  }),
  degradeReasons: z.object({
    'model-disabled': z.number().int(),
    'model-not-configured': z.number().int(),
    'model-error': z.number().int(),
    timeout: z.number().int(),
    'invalid-output': z.number().int(),
  }),
  redacted: z.number().int(),
  confirmed: z.number().int(),
  agreement: z.object({
    category: CountPairSchema,
    severity: CountPairSchema,
  }),
});

/**
 * R-032「应用 API 密钥」：应用自己写的六个端点。应用密钥代表服务账号，
 * 必须过期；明文只在签发与轮换的响应里出现。
 */

export const CreateServiceAccountBody = z.object({
  name: z.string().trim().min(1).max(128),
});

export const ServiceAccountSchema = z.object({
  id: z.string(),
  name: z.string(),
  disabledAt: z.string().nullable(),
});

export const ApplicationApiKeySchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  description: z.string().nullable(),
  start: z.string().nullable(),
  enabled: z.boolean(),
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
  lastUsedAt: z.string().nullable(),
  scope: z.unknown().nullable(),
});

/** 签发与轮换：明文只在这一个响应里。重放同一个幂等键时不再带明文。 */
export const CreatedApplicationApiKeySchema = z.object({
  key: ApplicationApiKeySchema,
  secret: z.string().optional(),
});

export const IssueApplicationApiKeyBody = z.object({
  name: z.string().trim().min(1).max(128),
  description: z.string().trim().max(500).optional(),
  expiresInDays: z.number().int().min(1).max(365),
});

/**
 * R-032 的补充：服务账号的角色就是授权插件里的权限集。名称在库里存成字符串，
 * 或 `{ key, ns }` 这样的词条描述符，页面拿它翻译。
 */
export const PermissionSetTitleSchema = z.union([
  z.string(),
  z.object({ key: z.string(), ns: z.string() }),
]);

export const ServiceAccountRoleSchema = z.object({
  key: z.string(),
  title: PermissionSetTitleSchema.nullable(),
});

/** 持有的权限集，以及可以给它的权限集清单（不含 root 与任何不受限制的权限集）。 */
export const ServiceAccountRolesSchema = z.object({
  roles: z.array(ServiceAccountRoleSchema),
  options: z.array(ServiceAccountRoleSchema),
});

export const ReplaceServiceAccountRolesBody = z.object({
  keys: z.array(z.string().min(1).max(128)),
});

/**
 * R-011 员工端点的请求与响应形状。
 *
 * 邮箱只作为入职的可选输入（不存档案、不回任何读端点）；口令也只在入职输入里出现，
 * 不进响应。响应 schema 逐列列出，多一列（尤其 email）就是暴露面扩大。
 */
const employeeId = z.string().min(1).max(64);
const employeeDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const optionalReference = employeeId.nullable().optional();

export const ListEmployeesQuery = z.object({
  q: z.string().min(1).max(64).optional(),
  status: z.enum(['active', 'left']).optional(),
  departmentId: employeeId.optional(),
  positionId: employeeId.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type ListEmployeesQueryInput = z.infer<typeof ListEmployeesQuery>;

export const EmployeeCandidatesQuery = z.object({
  q: z.string().min(1).max(64),
  departmentId: employeeId.optional(),
  departmentIds: z.string().max(512).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

export type EmployeeCandidatesQueryInput = z.infer<typeof EmployeeCandidatesQuery>;

export const HireEmployeeBody = z.object({
  name: z.string().trim().min(1).max(128),
  username: z.string().trim().min(1).max(64).optional(),
  email: z.string().trim().email().max(254).optional(),
  password: z.string().min(1).max(256).optional(),
  // 默认 true；false = 这个员工不登录系统（账号建成立即停用）。
  loginEnabled: z.boolean().optional(),
  hiredOn: employeeDate,
  positionId: optionalReference,
  gradeId: optionalReference,
  reportsToUserId: optionalReference,
  primaryDepartmentId: optionalReference,
});

export type HireEmployeeInput = z.infer<typeof HireEmployeeBody>;

export const LinkEmployeeBody = z.object({
  userId: employeeId,
  hiredOn: employeeDate,
  positionId: optionalReference,
  gradeId: optionalReference,
  reportsToUserId: optionalReference,
  primaryDepartmentId: optionalReference,
});

export type LinkEmployeeInput = z.infer<typeof LinkEmployeeBody>;

export const UpdateEmployeeBody = z
  .object({
    positionId: optionalReference,
    gradeId: optionalReference,
    reportsToUserId: optionalReference,
  })
  .refine(
    (value) =>
      Object.prototype.hasOwnProperty.call(value, 'positionId') ||
      Object.prototype.hasOwnProperty.call(value, 'gradeId') ||
      Object.prototype.hasOwnProperty.call(value, 'reportsToUserId'),
    'At least one of positionId, gradeId or reportsToUserId is required',
  );

export type UpdateEmployeeInput = z.infer<typeof UpdateEmployeeBody>;

export const LeaveEmployeeBody = z.object({
  leftOn: employeeDate,
  note: z.string().trim().max(500).optional(),
});

export type LeaveEmployeeInput = z.infer<typeof LeaveEmployeeBody>;

export const RehireEmployeeBody = z.object({
  hiredOn: employeeDate,
  primaryDepartmentId: optionalReference,
  positionId: optionalReference,
  gradeId: optionalReference,
  reportsToUserId: optionalReference,
});

export type RehireEmployeeInput = z.infer<typeof RehireEmployeeBody>;

export const EmployeeListRowSchema = z.object({
  userId: z.string(),
  employeeNo: z.string(),
  name: z.string().nullable(),
  username: z.string().nullable(),
  primaryDepartmentName: z.string().nullable(),
  positionName: z.string().nullable(),
  gradeName: z.string().nullable(),
  status: z.enum(['active', 'left']),
  // 只读：账号没有停用就是 true。
  loginEnabled: z.boolean(),
  hiredOn: z.string(),
});

export const EmployeeDetailSchema = EmployeeListRowSchema.extend({
  secondaryDepartmentNames: z.array(z.string()),
  reportsToName: z.string().nullable(),
  leftOn: z.string().nullable(),
});

export const EmployeeChangeSchema = z.object({
  kind: z.enum(['hired', 'left', 'rehired', 'position', 'grade', 'reportsTo']),
  fromValue: z.string().nullable(),
  toValue: z.string().nullable(),
  occurredOn: z.string(),
  note: z.string().nullable(),
  actorName: z.string().nullable(),
  createdAt: z.string(),
});

export const EmployeeCandidateSchema = z.object({
  userId: z.string(),
  name: z.string().nullable(),
  username: z.string().nullable(),
  employeeNo: z.string(),
  primaryDepartmentName: z.string().nullable(),
});

export const PositionSchema = z.object({
  id: z.string(),
  title: z.string(),
  active: z.boolean(),
  sortOrder: z.number(),
});

export const JobGradeSchema = z.object({
  id: z.string(),
  title: z.string(),
  rank: z.number(),
  active: z.boolean(),
});

export const CreatePositionBody = z.object({
  id: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(128),
  sortOrder: z.number().int().min(-2147483648).max(2147483647).optional(),
});

export const UpdatePositionBody = z.object({
  title: z.string().trim().min(1).max(128).optional(),
  sortOrder: z.number().int().min(-2147483648).max(2147483647).optional(),
  active: z.boolean().optional(),
});

export const CreateJobGradeBody = z.object({
  id: z.string().trim().min(1).max(32),
  title: z.string().trim().min(1).max(128),
  rank: z.number().int().min(-2147483648).max(2147483647).optional(),
});

export const UpdateJobGradeBody = z.object({
  title: z.string().trim().min(1).max(128).optional(),
  rank: z.number().int().min(-2147483648).max(2147483647).optional(),
  active: z.boolean().optional(),
});

// R-025 班次定义：时间都是零点起的整数分钟数，跨天由 end < start 推出，不放进响应。
const shiftId = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[A-Z0-9][A-Z0-9_-]*$/u, 'Expected an uppercase shift code');
const shiftMinute = z.number().int().min(0).max(1439);
const shiftTitle = z.string().trim().min(1).max(64);

export const ShiftSchema = z.object({
  id: z.string(),
  title: z.string(),
  startMinute: z.number(),
  endMinute: z.number(),
  breakStartMinute: z.number().nullable(),
  breakEndMinute: z.number().nullable(),
  active: z.boolean(),
  sortOrder: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const ShiftListQuery = z.object({
  // 查询串里的 'false' 不能靠 z.coerce.boolean()（它会把任意非空串变成 true）。
  includeInactive: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const ShiftListSchema = z.object({
  items: z.array(ShiftSchema),
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
});

export const CreateShiftBody = z
  .object({
    id: shiftId,
    title: shiftTitle,
    startMinute: shiftMinute,
    endMinute: shiftMinute,
    breakStartMinute: shiftMinute.nullable().optional(),
    breakEndMinute: shiftMinute.nullable().optional(),
    sortOrder: z.number().int().optional(),
  })
  .strict();

/**
 * 不可改的键要交给端点自己映射成 422 SHIFT_FIELD_IMMUTABLE，不能在这里被 zod 拦成 400，
 * 所以用 passthrough；空请求也留给端点（400），这样两种拒绝的理由各自明确。
 */
export const UpdateShiftBody = z
  .object({
    title: shiftTitle.optional(),
    sortOrder: z.number().int().optional(),
  })
  .passthrough();

/**
 * R-014 MVP：往来单位。请求体不收 `code`（由底座发号器发），响应逐列列出，
 * 始终没有 createdById（人员标识）；联系方式是业务字段，允许出现。
 *
 * 复刻波 0 加片：七个可选键（分组码、销售员/采购员账号标识、收款三列），按侧裁列后
 * 才出现在响应里；人员只回 { userId, name }，联行号只收数字与字母（待补查 2 的默认）。
 */
const partnerName = z.string().trim().min(1).max(128);
const nullablePartnerText = (max: number) =>
  z.union([z.string().trim().min(1).max(max), z.null()]).optional();
const nullableBankCode = z
  .union([
    z.string().trim().min(1).max(32).regex(/^[A-Za-z0-9]+$/u),
    z.null(),
  ])
  .optional();

/** 人员只暴露两列；邮箱、手机号、工号、部门不进任何响应。 */
const PersonRefSchema = z.object({
  userId: z.string(),
  name: z.string().nullable(),
});

const partnerExtraView = {
  customerGroupCode: z.string().nullable().optional(),
  supplierGroupCode: z.string().nullable().optional(),
  salesperson: PersonRefSchema.nullable().optional(),
  buyer: PersonRefSchema.nullable().optional(),
  payeeAccountNo: z.string().nullable().optional(),
  payeeBankName: z.string().nullable().optional(),
  payeeBankCode: z.string().nullable().optional(),
} as const;

const partnerExtraInput = {
  customerGroupCode: nullablePartnerText(32),
  supplierGroupCode: nullablePartnerText(32),
  salespersonUserId: nullablePartnerText(64),
  buyerUserId: nullablePartnerText(64),
  payeeAccountNo: nullablePartnerText(64),
  payeeBankName: nullablePartnerText(128),
  payeeBankCode: nullableBankCode,
} as const;

export const PartnerSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  isCustomer: z.boolean(),
  isSupplier: z.boolean(),
  status: z.enum(['active', 'inactive']),
  contactName: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  address: z.string().nullable(),
  taxId: z.string().nullable(),
  note: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  ...partnerExtraView,
});

export const ContactSchema = z.object({
  id: z.string(),
  partnerId: z.string(),
  name: z.string(),
  title: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  isPrimary: z.boolean(),
});

export const AddressSchema = z.object({
  id: z.string(),
  partnerId: z.string(),
  address: z.string(),
  isDefault: z.boolean(),
  status: z.enum(['active', 'inactive']),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const PartnerDetailSchema = PartnerSchema.extend({
  contacts: z.array(ContactSchema),
  addresses: z.array(AddressSchema).optional(),
});

export const PartnerListSchema = z.object({
  items: z.array(PartnerSchema),
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
});

/** kind 过滤 isCustomer / isSupplier；status 不传表示全部；q 匹配名称与编码。 */
export const PartnerListQuery = z.object({
  kind: z.enum(['customer', 'supplier']).optional(),
  q: z.string().min(1).max(128).optional(),
  status: z.enum(['active', 'inactive']).optional(),
  customerGroupCode: z.string().min(1).max(32).optional(),
  supplierGroupCode: z.string().min(1).max(32).optional(),
  salespersonUserId: z.string().min(1).max(64).optional(),
  buyerUserId: z.string().min(1).max(64).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type PartnerListQueryInput = z.infer<typeof PartnerListQuery>;

/** 选项端点：只回 id/code/name，q 匹配编码与名称，kind 过滤客户/供应商。 */
export const PartnerOptionsQuery = z.object({
  kind: z.enum(['customer', 'supplier']).optional(),
  q: z.string().min(1).max(128).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export const PartnerOptionSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
});
export const PartnerOptionsSchema = z.object({
  items: z.array(PartnerOptionSchema),
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
});

/**
 * 两个标志都不给时不在 schema 层拒，交给服务抛 422 PARTNER_KIND_REQUIRED，
 * 这样无授权的人先被 403 拦下、拿不到规则码（照 routes/shifts.ts）。
 */
export const CreatePartnerBody = z.object({
  name: partnerName,
  isCustomer: z.boolean().default(false),
  isSupplier: z.boolean().default(false),
  contactName: nullablePartnerText(128),
  phone: nullablePartnerText(64),
  email: nullablePartnerText(254),
  address: nullablePartnerText(512),
  taxId: nullablePartnerText(64),
  note: nullablePartnerText(2000),
  ...partnerExtraInput,
});
export type CreatePartnerInput = z.infer<typeof CreatePartnerBody>;

export const UpdatePartnerBody = z.object({
  name: partnerName.optional(),
  status: z.enum(['active', 'inactive']).optional(),
  contactName: nullablePartnerText(128),
  phone: nullablePartnerText(64),
  email: nullablePartnerText(254),
  address: nullablePartnerText(512),
  taxId: nullablePartnerText(64),
  note: nullablePartnerText(2000),
  ...partnerExtraInput,
});
export type UpdatePartnerInput = z.infer<typeof UpdatePartnerBody>;

export const CreateContactBody = z.object({
  name: partnerName,
  title: nullablePartnerText(128),
  phone: nullablePartnerText(64),
  email: nullablePartnerText(254),
  isPrimary: z.boolean().optional(),
});
export type CreateContactInput = z.infer<typeof CreateContactBody>;

export const UpdateContactBody = z.object({
  name: partnerName.optional(),
  title: nullablePartnerText(128),
  phone: nullablePartnerText(64),
  email: nullablePartnerText(254),
  isPrimary: z.boolean().optional(),
});
export type UpdateContactInput = z.infer<typeof UpdateContactBody>;

export const CreateAddressBody = z.object({
  address: z.string().trim().min(1).max(512),
  isDefault: z.boolean().optional(),
});
export type CreateAddressInput = z.infer<typeof CreateAddressBody>;

export const UpdateAddressBody = z.object({
  address: z.string().trim().min(1).max(512).optional(),
  isDefault: z.boolean().optional(),
  status: z.enum(['active', 'inactive']).optional(),
});
export type UpdateAddressInput = z.infer<typeof UpdateAddressBody>;

/* -------------------------------------------------------------------------- */
/* R-019 MVP：物料主数据（物料 / 计量单位 / 物料分类）                          */
/* -------------------------------------------------------------------------- */

/** 状态与类型是封闭枚举；前端照这些字面量做筛选与表单。 */
const itemStatus = z.enum(['active', 'inactive']);
// RS-ITM-025：服务类物品只用于销售 / 采购 / 报价行，不能进 BOM 与出入库行。
const itemTypeValue = z.enum(['material', 'product', 'service']);

/** 可空文本：不给键是不动，null 是清掉，空串是 400（同反馈单的写法）。 */
const itemNullableText = (max: number) =>
  z.union([z.string().trim().min(1).max(max), z.null()]).optional();

const itemCode = z.string().min(1).max(64);
const unitCodeValue = z.string().trim().min(1).max(16);
const categoryCodeValue = z.string().trim().min(1).max(32);
const itemName = z.string().trim().min(1).max(128);
const unitName = z.string().trim().min(1).max(64);
const idValue = z.string().trim().min(1).max(64);
const decimals = z.number().int().min(0).max(10);

/** 列表共用的分页与搜索；q 是不区分大小写的包含匹配。 */
const listPaging = {
  q: z.string().min(1).max(64).optional(),
  status: itemStatus.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
};

/** `includeSubcategories=1` 让 categoryCode 连子孙类目一起筛；不传时仍是精确匹配。 */
const includeSubcategories = z
  .enum(['0', '1'])
  .optional()
  .transform((value) => value === '1');

export const ItemListQuery = z.object({
  ...listPaging,
  itemType: itemTypeValue.optional(),
  categoryCode: z.string().min(1).max(32).optional(),
  brand: z.string().min(1).max(64).optional(),
  includeSubcategories,
  // 复刻补齐 第 1 条：库存状况按余额与上下限派生；展示状态是 status 的别名。
  // R-086 第三批复刻：负库存单独一档。
  stockStatus: z.enum(['belowMin', 'aboveMax', 'normal', 'negative']).optional(),
  displayStatus: itemStatus.optional(),
  // R019-06：默认只看未隐藏；带 `hidden=true` 只看已隐藏，`all` 两者都回。
  hidden: z.enum(['false', 'true', 'all']).optional().default('false'),
});
export type ItemListQueryInput = z.infer<typeof ItemListQuery>;

/** 选项端点：q 匹配编码、名称、规格与条码；unit 是单位名，取不到时退回编码。 */
export const ItemOptionsQuery = z.object({
  q: z.string().min(1).max(64).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export const ItemOptionSchema = z.object({
  id: z.string(),
  code: itemCode,
  name: itemName,
  spec: z.string().nullable(),
  unit: z.string(),
  // RS-SAL-005：订单明细的五列物品属性随选项回包带出；价格与库存仍不出现。
  englishName: z.string().nullable(),
  barcode: z.string().nullable(),
  brand: z.string().nullable(),
  manufacturerModel: z.string().nullable(),
  categoryCode: z.string().nullable(),
  // RS-SAL-005：明细图片列只带首图 id（imageFileIds 的第一个）；没有图片是 null，不是缺键。
  itemImageFileId: z.string().nullable(),
});
export const ItemOptionsSchema = z.object({
  items: z.array(ItemOptionSchema),
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
});

/**
 * R-020 复刻补齐第三批 RS-INV-005 / R-022 第三批 RS-SAL-003 的扫码窄读：
 * `code` 是物品的条码或编码，精确匹配，不做模糊搜索。
 */
export const ItemLookupQuery = z.object({
  code: z.string().min(1).max(128),
});
/** 只回物品七键，不带两个基准价、库存、客户、供应商。 */
export const ItemLookupSchema = z.object({
  item: z.object({
    id: z.string(),
    code: z.string(),
    name: z.string(),
    spec: z.string().nullable(),
    unitCode: z.string(),
    barcode: z.string().nullable(),
    status: z.string(),
  }),
});

/** parentId=root 取顶层类目；其它值精确匹配父 id。 */
export const DictionaryListQuery = z.object({
  ...listPaging,
  parentId: z.string().min(1).max(64).optional(),
});
export type DictionaryListQueryInput = z.infer<typeof DictionaryListQuery>;

/** RS-ITM-011：图片与附件只回摘要，不带盘符、存储键或建单人。 */
const ItemFileSchema = z.object({
  id: z.string(),
  name: z.string(),
  contentType: z.string(),
  size: z.number(),
});

export const ItemSchema = z.object({
  id: z.string(),
  code: itemCode,
  name: itemName,
  spec: z.string().nullable(),
  itemType: itemTypeValue,
  categoryCode: z.string().nullable(),
  unitCode: unitCodeValue,
  status: itemStatus,
  // R019-06：列表与选择器默认排除；详情照常回。
  hidden: z.boolean(),
  legacyCode: z.string().nullable(),
  note: z.string().nullable(),
  createdById: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  // 复刻波 0 加片：两个基准价只在持有对应价格动作时由端点放出，所以这里是可选的。
  englishName: z.string().nullable(),
  stockMin: z.number().nullable(),
  stockMax: z.number().nullable(),
  basePurchasePrice: z.number().nullable().optional(),
  baseSalesPrice: z.number().nullable().optional(),
  barcode: z.string().nullable(),
  brand: z.string().nullable(),
  manufacturerModel: z.string().nullable(),
  auxUnitCode: z.string().nullable(),
  unitRatio: z.number().nullable(),
  purchaseLeadDays: z.number().int().nullable(),
  // 复刻补齐 第 1 条：两个键只在持有 inventory:stockView 时由端点放出。
  currentStock: z.number().optional(),
  stockStatus: z.enum(['belowMin', 'aboveMax', 'normal', 'negative']).optional(),
  // RS-ITM-011：描述与图片 id 数组是库列；images / files 只在详情端点拼出来。
  description: z.string().nullable(),
  imageFileIds: z.array(z.string()).nullable(),
  // RS-SAL-005：订单明细的图片列只读首图，读时从 imageFileIds 派生，不是库列。
  itemImageFileId: z.string().nullable(),
  images: z.array(ItemFileSchema).optional(),
  files: z.array(ItemFileSchema).optional(),
});

/** 复刻补齐 第 2 条：物品详情的四段往来摘要；没授权的段是空数组，不是 403。 */
export const ItemRelationsSchema = z.object({
  purchases: z.array(z.object({
    orderNo: z.string(),
    orderDate: z.string(),
    qty: z.number(),
    amount: z.number().nullable(),
  })),
  sales: z.array(z.object({
    orderNo: z.string(),
    orderDate: z.string(),
    qty: z.number(),
    amount: z.number().nullable(),
  })),
  stockTransactions: z.array(z.object({
    docNo: z.string(),
    at: z.string(),
    qtyDelta: z.number(),
    balanceAfter: z.number(),
  })),
  boms: z.array(z.object({
    docNo: z.string(),
    version: z.string(),
    isDefault: z.boolean(),
    dailyOutput: z.number().nullable(),
  })),
});

export const UnitSchema = z.object({
  code: unitCodeValue,
  name: unitName,
  decimals: z.number().int(),
  status: itemStatus,
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const CategorySchema = z.object({
  id: z.string(),
  code: categoryCodeValue,
  name: unitName,
  parentId: z.string().nullable(),
  status: itemStatus,
  createdAt: z.string(),
  updatedAt: z.string(),
  sort: z.number().int(),
  /** 从根到它自己；页面拼一/二/三级目录用。 */
  path: z.array(z.object({ code: z.string(), name: z.string() })),
});

export const ItemListSchema = z.object({
  items: z.array(ItemSchema),
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
});
export const UnitListSchema = z.object({
  items: z.array(UnitSchema),
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
});
export const CategoryListSchema = z.object({
  items: z.array(CategorySchema),
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
});

/**
 * 复刻波 0 加片的 11 个可选键。越界值（负价、负提前期、上下限倒挂）留到服务层
 * 映射成 422 规则码，不在 zod 里变成 400；PATCH 的 null 表示清空。
 */
const itemExtCreate = {
  englishName: itemNullableText(128),
  stockMin: z.number().optional(),
  stockMax: z.number().optional(),
  basePurchasePrice: z.number().optional(),
  baseSalesPrice: z.number().optional(),
  barcode: itemNullableText(64),
  brand: itemNullableText(64),
  manufacturerModel: itemNullableText(128),
  auxUnitCode: itemNullableText(16),
  unitRatio: z.number().optional(),
  purchaseLeadDays: z.number().int().optional(),
};
const itemExtUpdate = {
  englishName: itemNullableText(128),
  stockMin: z.number().nullable().optional(),
  stockMax: z.number().nullable().optional(),
  basePurchasePrice: z.number().nullable().optional(),
  baseSalesPrice: z.number().nullable().optional(),
  barcode: itemNullableText(64),
  brand: itemNullableText(64),
  manufacturerModel: itemNullableText(128),
  auxUnitCode: itemNullableText(16),
  unitRatio: z.number().nullable().optional(),
  purchaseLeadDays: z.number().int().nullable().optional(),
};

/**
 * RS-ITM-011：图片最多 6 个、附件最多 10 个，由 zod 守上限；空 id 与越界
 * 由服务层映射成 ITEM_FILE_INVALID / ITEM_IMAGE_TOO_MANY 的 422。描述是纯文本，
 * 空串在服务层清成 null，换行原样保留。
 */
// 数量上限由服务层按规则码报 422，不在 zod 里变成 400。
const itemFileIds = () => z.array(z.string().trim().min(1).max(64));
const itemMediaCreate = {
  description: z.string().max(20000).optional(),
  imageFileIds: itemFileIds().optional(),
  fileIds: itemFileIds().optional(),
};
const itemMediaUpdate = {
  description: z.string().max(20000).nullable().optional(),
  imageFileIds: itemFileIds().nullable().optional(),
  fileIds: itemFileIds().nullable().optional(),
};

/**
 * 建物料不收 code：编码由 R-016 发号服务在服务端事务里发。
 * 请求体里带了 code 也被 z.object 剥掉，不在入库值里出现。
 */
export const CreateItemBody = z.object({
  name: itemName,
  itemType: itemTypeValue,
  unitCode: unitCodeValue,
  spec: itemNullableText(128),
  categoryCode: itemNullableText(32),
  legacyCode: itemNullableText(64),
  note: itemNullableText(2000),
  ...itemExtCreate,
  ...itemMediaCreate,
});
export type CreateItemInput = z.infer<typeof CreateItemBody>;

/**
 * PATCH 用 passthrough：带 code 要由端点映射成 422 ITEM_CODE_IMMUTABLE，
 * 空请求体要映射成 422 ITEM_EMPTY_PATCH，不能在这里变成 400。
 */
export const UpdateItemBody = z
  .object({
    name: itemName.optional(),
    itemType: itemTypeValue.optional(),
    unitCode: unitCodeValue.optional(),
    spec: itemNullableText(128),
    categoryCode: itemNullableText(32),
    status: itemStatus.optional(),
    // R019-06：改状态同一个端点收这个开关；true / false 都收。
    hidden: z.boolean().optional(),
    legacyCode: itemNullableText(64),
    note: itemNullableText(2000),
    ...itemExtUpdate,
    ...itemMediaUpdate,
  })
  .passthrough();
export type UpdateItemInput = z.infer<typeof UpdateItemBody>;

export const CreateUnitBody = z.object({
  code: unitCodeValue,
  name: unitName,
  decimals: decimals.optional(),
});
export type CreateUnitInput = z.infer<typeof CreateUnitBody>;

export const UpdateUnitBody = z
  .object({
    name: unitName.optional(),
    decimals: decimals.optional(),
    status: itemStatus.optional(),
  })
  .passthrough();
export type UpdateUnitInput = z.infer<typeof UpdateUnitBody>;

const categorySort = z.number().int().min(0);

export const CreateCategoryBody = z.object({
  id: idValue,
  code: categoryCodeValue,
  name: unitName,
  parentId: z.string().trim().min(1).max(64).nullable().optional(),
  sort: categorySort.optional(),
});
export type CreateCategoryInput = z.infer<typeof CreateCategoryBody>;

export const UpdateCategoryBody = z
  .object({
    name: unitName.optional(),
    parentId: z.string().trim().min(1).max(64).nullable().optional(),
    status: itemStatus.optional(),
    sort: categorySort.optional(),
  })
  .passthrough();
export type UpdateCategoryInput = z.infer<typeof UpdateCategoryBody>;

/** R-021 加片：单据附件可选键，建改（草稿）请求体共用同一个约束。 */
export const FileIdsSchema = z.array(z.string().min(1).max(64)).optional();
export const DocFileIdParam = z.object({ id: z.string().min(1).max(64) });

/** R-068 工具加片：三步端点的路径参数、请求体与报告形状。报告只回行号、错误码与固定文案。 */
export const ImportKindParam = z.object({
  kind: z.enum(['items', 'partners', 'warehouses', 'bizDict', 'openingStock']),
});
export const ImportDryRunBody = z.object({ token: z.string().min(1).max(128) });
export const ImportCommitBody = z.object({
  token: z.string().min(1).max(128),
  mode: z.enum(['skip', 'update']),
});
export const ImportIssueSchema = z.object({
  row: z.number().int().nonnegative(),
  code: z.string().min(1),
  message: z.string().min(1),
});
export const ImportReportSchema = z.object({
  kind: z.string().min(1),
  rowCount: z.number().int().nonnegative(),
  wouldCreate: z.number().int().nonnegative(),
  wouldSkip: z.number().int().nonnegative(),
  wouldUpdate: z.number().int().nonnegative(),
  errorCount: z.number().int().nonnegative(),
  issues: z.array(ImportIssueSchema),
});

/** 路径参数先按字符串收，非法种类留给端点回 404 IMPORT_KIND_INVALID。 */
export const ImportKindRawParam = z.object({ kind: z.string().min(1) });

/** RS-SAL-007 / RS-PUR-017 / RS-INV-006：preview=true 时回解析后的行与解析出的 id。 */
export const ImportPreviewRowSchema = z.object({
  row: z.number().int().nonnegative(),
  values: z.record(z.string(), z.string()),
  ids: z.record(z.string(), z.string()),
  issues: z.array(ImportIssueSchema),
});
export const ImportParseResponseSchema = z.object({
  token: z.string().min(1),
  rowCount: z.number().int().nonnegative(),
  headers: z.array(z.string()),
  issues: z.array(ImportIssueSchema),
  preview: z.object({
    rows: z.array(ImportPreviewRowSchema),
    items: z.array(z.object({
      id: z.string(),
      code: z.string(),
      name: z.string(),
      spec: z.string().nullable(),
      itemType: z.string(),
      categoryCode: z.string().nullable(),
      unitCode: z.string(),
      status: z.string(),
    })),
    warehouses: z.array(z.object({
      id: z.string(),
      code: z.string(),
      name: z.string(),
      status: z.string(),
    })),
  }).optional(),
});

/* -------------------------------------------------------------------------- */
/* R-019 波 2：BOM（头、配件行、版本选取与展开）                                */
/* -------------------------------------------------------------------------- */

const bomDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const bomId = z.string().min(1).max(64);
const bomNullableText = (max: number) =>
  z.union([z.string().min(1).max(max), z.null()]).optional();

export const BomLineSchema = z.object({
  id: z.string(),
  lineNo: z.number().int(),
  itemId: z.string(),
  qty: z.number(),
  // RS-ITM-019：损耗率是 0 到 1 的小数，越界在路由 schema 就拒绝。
  lossRate: z.number().min(0).max(1),
  childBomId: z.string().nullable(),
  note: z.string().nullable(),
  // 七个键，不含两个基准价：它们是 items 上另一把锁管的列。
  // RS-ITM-020：基准采购价只在持有 items.viewPurchasePrice 时出现，键是可选的。
  item: z.object({
    id: z.string(),
    code: z.string(),
    name: z.string(),
    spec: z.string().nullable(),
    unitCode: z.string(),
    brand: z.string().nullable(),
    manufacturerModel: z.string().nullable(),
    basePurchasePrice: z.number().nullable().optional(),
  }),
});

const BomFileSchema = z.object({
  id: z.string(), name: z.string(), contentType: z.string(), size: z.number(),
});

/** BOM 工序区：operationCode / name 是保存时的快照；负责人只回标识与姓名。 */
export const BomOperationSchema = z.object({
  id: z.string(),
  stepNo: z.number().int(),
  operationId: z.string().nullable(),
  operationCode: z.string(),
  name: z.string(),
  unitWorkload: z.number().nullable(),
  workCenterId: z.string().nullable(),
  workCenter: z.object({
    id: z.string(), code: z.string(), name: z.string(),
  }).nullable(),
  owner: z.object({ userId: z.string(), name: z.string() }).nullable(),
  unitPrice: z.number().nullable(),
  note: z.string().nullable(),
  sourceKey: z.string().nullable(),
  files: z.array(BomFileSchema),
});

export const BomBriefSchema = z.object({
  bomId: z.string(),
  docNo: z.string(),
  version: z.string(),
  productId: z.string(),
  isDefault: z.boolean(),
  effectiveFrom: z.string(),
  effectiveTo: z.string().nullable(),
});

export const UnitCostMessageSchema = z.enum([
  'no-effective-bom',
  'missing-purchase-price',
  'missing-operation-price',
  'bom-unavailable',
]);

export const UnitCostSchema = z.object({
  materialCost: z.number().nullable(),
  operationCost: z.number().nullable(),
  totalCost: z.number().nullable(),
  complete: z.boolean(),
  bomDocNo: z.string().nullable(),
  messages: z.array(UnitCostMessageSchema),
});

/** BOM 详情的成本块：没有 items.viewPurchasePrice 时材料合计与合计两个键不出现。 */
export const BomUnitCostSchema = z.object({
  materialCost: z.number().nullable().optional(),
  operationCost: z.number().nullable().optional(),
  totalCost: z.number().nullable().optional(),
  complete: z.boolean(),
  bomDocNo: z.string().nullable().optional(),
  messages: z.array(UnitCostMessageSchema),
});

export const BomSchema = z.object({
  id: z.string(),
  docNo: z.string(),
  version: z.string(),
  product: z.object({
    id: z.string(), code: z.string(), name: z.string(),
    spec: z.string().nullable(), unitCode: z.string(),
  }),
  isDefault: z.boolean(),
  effectiveFrom: z.string(),
  effectiveTo: z.string().nullable(),
  dailyOutput: z.number().nullable(),
  // RS-ITM-024: BOM group code from the bom_group business dictionary; null when ungrouped.
  groupCode: z.string().nullable(),
  status: z.enum(['active', 'inactive']),
  remark: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lines: z.array(BomLineSchema),
  operations: z.array(BomOperationSchema),
  files: z.array(BomFileSchema),
  unitCost: BomUnitCostSchema.optional(),
});
export const BomListSchema = z.object({
  items: z.array(BomSchema),
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
});

export const ExplodeResultSchema = z.object({
  productId: z.string(),
  asOf: z.string(),
  levels: z.number(),
  root: BomBriefSchema,
  nodes: z.array(z.object({
    nodeId: z.string(),
    parentNodeId: z.string().nullable(),
    bomId: z.string(),
    docNo: z.string(),
    version: z.string(),
    itemId: z.string(),
    item: z.object({
      id: z.string(), code: z.string(), name: z.string(),
      spec: z.string().nullable(), unitCode: z.string(),
    }),
    qtyPerUnit: z.number(),
    lossRate: z.number(),
    effectiveQty: z.number(),
    depth: z.number(),
  })),
  totals: z.array(z.object({
    itemId: z.string(), code: z.string(), name: z.string(),
    unitCode: z.string(), qty: z.number(),
    basePurchasePrice: z.number().nullable().optional(),
    estimatedCost: z.number().nullable().optional(),
  })),
  cycles: z.array(z.array(z.string())),
});

export const BomListQuery = z.object({
  ...listPaging,
  productId: bomId.optional(),
  status: z.enum(['active', 'inactive']).optional(),
  effectiveOn: bomDate.optional(),
});

/** levels 先按字符串收，端点自己解析成 1 / n / all，非法值映射成 400 规则码。 */
export const ExplodeQuery = z.object({
  productId: bomId,
  asOf: bomDate,
  levels: z.string().optional(),
  includeCost: z.enum(['0', '1']).optional(),
});
export type ExplodeQueryInput = z.infer<typeof ExplodeQuery>;

export const EffectiveQuery = z.object({
  productId: bomId,
  asOf: bomDate,
});

const bomLineBody = z.object({
  itemId: bomId,
  qty: z.number(),
  // RS-ITM-019：同上，0 到 1；provider 层另有同一道边界，两层都保留。
  lossRate: z.number().min(0).max(1).optional(),
  childBomId: bomId.optional(),
  note: bomNullableText(500),
});

/** 工序区请求体；createdById / createdAt 不在 schema 里，传了也会被剥掉。 */
const bomOperationBody = z.object({
  stepNo: z.number().int().min(1),
  operationId: bomId.nullable().optional(),
  operationCode: z.string().min(1).max(64),
  name: z.string().min(1).max(128),
  unitWorkload: z.number().nullable().optional(),
  workCenterId: bomId.nullable().optional(),
  ownerUserId: bomId.nullable().optional(),
  unitPrice: z.number().nullable().optional(),
  note: bomNullableText(500),
  sourceKey: z.string().max(64).nullable().optional(),
  fileIds: z.array(z.string().min(1)).max(10).optional(),
});

/** docNo 由发号器写，请求体里给了也剥掉；version 由请求体给。 */
export const CreateBomBody = z.object({
  version: z.string().min(1).max(16),
  productId: bomId,
  isDefault: z.boolean().optional(),
  effectiveFrom: bomDate,
  effectiveTo: bomDate.nullable().optional(),
  dailyOutput: z.number().nullable().optional(),
  groupCode: z.string().max(64).nullable().optional(),
  remark: z.string().max(1000).optional(),
  fileIds: z.array(z.string().min(1)).max(10).optional(),
  lines: z.array(bomLineBody),
  operations: z.array(bomOperationBody).optional(),
});
export type CreateBomBodyInput = z.infer<typeof CreateBomBody>;

/**
 * R019-05：复制请求可带生效区间；带了就按请求建，没带时才由服务端推导
 * （源版本有结束日取其次日、结束日为空；源版本此后一直生效则拒绝并要求先设结束日期）。
 */
export const CopyBomBody = z.object({
  effectiveFrom: bomDate.optional(),
  effectiveTo: bomDate.nullable().optional(),
});
export type CopyBomBodyInput = z.infer<typeof CopyBomBody>;

export const UpdateBomBody = z.object({
  version: z.string().min(1).max(16).optional(),
  isDefault: z.boolean().optional(),
  effectiveFrom: bomDate.optional(),
  effectiveTo: bomDate.nullable().optional(),
  dailyOutput: z.number().nullable().optional(),
  status: z.enum(['active', 'inactive']).optional(),
  groupCode: z.string().max(64).nullable().optional(),
  remark: z.string().max(1000).optional(),
  fileIds: z.array(z.string().min(1)).max(10).optional(),
  lines: z.array(bomLineBody).optional(),
  operations: z.array(bomOperationBody).optional(),
});
export type UpdateBomBodyInput = z.infer<typeof UpdateBomBody>;

/**
 * 编码查重的只读查询：只带编码、要排除的自己，以及字典条目需要的字典类型。
 * 响应只有 `{ available }`，不回占用者的任何信息。
 */
export const CodeAvailabilityQuery = z.object({
  type: z.enum(['warehouse', 'shift', 'unit', 'category', 'bizDictEntry']),
  code: z.string().min(1).max(128),
  excludeId: z.string().min(1).max(128).optional(),
  dictType: z.string().min(1).max(64).optional(),
});
export type CodeAvailabilityQueryInput = z.infer<typeof CodeAvailabilityQuery>;

/**
 * R-080：所有作废 / 撤回 / 更正端点共用的理由入参。
 * schema 里可选（为空时不在这里报 400），必填规则由 recordOperation 统一守，
 * 这样没带理由时业务写入与操作记录一起回滚，错误码始终是 OPLOG_REASON_REQUIRED。
 */
export const VoidReasonBody = z.object({
  reason: z.string().min(1).max(200).optional(),
});
