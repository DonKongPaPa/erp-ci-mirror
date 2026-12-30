import type { ApiClient } from '@nocobase/app-client';

/** R-026 第二片：反馈单的业务单据类型固定枚举（与 server/routes/schemas.ts 一致）。 */
export const FEEDBACK_BIZ_DOC_TYPES = [
  'sales_order',
  'purchase_order',
  'receivable_recon',
  'sales_return',
  'other',
] as const;

export type FeedbackBizDocType = (typeof FEEDBACK_BIZ_DOC_TYPES)[number];

export interface FeedbackAttachment {
  readonly id: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly size: number;
  /** 取内容的端点地址；页面只把它作为链接，不自己拼地址。 */
  readonly url: string;
  /** 内容被清除的时间；非空时只显示说明与日期，不再给会 410 的链接。 */
  readonly purgedAt?: string | null;
}

export interface FeedbackScreening {
  readonly category: string | null;
  readonly severity: string | null;
  readonly suggestedOwner: string | null;
  readonly summary: string | null;
  readonly confidence: string | null;
  readonly outcome: string;
}

export interface FeedbackTicket {
  readonly id: string;
  readonly code: string;
  readonly state: string;
}

/** 提交人看到的初筛进度：只有结论、一句话说明与初筛时间，没有完整推理。 */
export interface FeedbackProgressScreening {
  readonly outcome: string;
  readonly summary: string | null;
  readonly createdAt: string;
}

/** 提交人看到的工单进度：只暴露经办人姓名，不带联系方式、部门或账号。 */
export interface FeedbackProgressTicket {
  readonly code: string;
  readonly state: string;
  readonly assigneeName: string | null;
  readonly resolution: string | null;
  readonly closedAt: string | null;
}

export type FeedbackProgressStage = 'needs-review' | 'dispatched' | 'discarded';

export interface FeedbackProgress {
  readonly status: 'open' | 'discarded';
  readonly stage: FeedbackProgressStage | null;
  readonly screening: FeedbackProgressScreening | null;
  readonly ticket: FeedbackProgressTicket | null;
}

/** 一行反馈。`note`、`discardedBy`、初筛与工单只在持「维护反馈单」的响应里有；进度只在「我的反馈」里有。 */
export interface FeedbackRow {
  readonly id: string;
  readonly channel: string;
  readonly content: string;
  readonly receivedAt: string;
  readonly status: 'open' | 'discarded';
  readonly customerName: string | null;
  readonly productName: string | null;
  readonly model: string | null;
  readonly batchNo: string | null;
  readonly bizDocType: string | null;
  readonly bizDocNo: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly submitterName: string | null;
  /** 附件标识（含显示顺序）；编辑时作为「我以为的旧值」送回服务端做冲突判定。 */
  readonly attachmentIds: readonly string[] | null;
  readonly attachments: readonly FeedbackAttachment[];
  /** 端点算好的行级能力：本行能不能改、能不能丢弃。只读的「我的反馈」里两者都是 false。 */
  readonly canEdit: boolean;
  readonly canDiscard: boolean;
  readonly note?: string | null;
  readonly discardedBy?: string | null;
  readonly discardReason?: string | null;
  readonly screening?: FeedbackScreening;
  readonly ticket?: FeedbackTicket | null;
  readonly progress?: FeedbackProgress | null;
}

export interface FeedbackList {
  readonly items: readonly FeedbackRow[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export type FeedbackProgressFilter =
  | 'pending-review'
  | 'in-progress'
  | 'closed';

export interface FeedbackListQuery {
  readonly status?: 'open' | 'discarded';
  readonly progress?: FeedbackProgressFilter;
  readonly pending?: boolean;
  readonly overdue?: boolean;
  readonly q?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface CreateFeedbackInput {
  readonly channel: 'web' | 'proxy';
  readonly customerName?: string;
  readonly senderName?: string;
  readonly senderContact?: string;
  readonly productName?: string;
  readonly model?: string;
  readonly batchNo?: string;
  readonly bizDocType?: FeedbackBizDocType;
  readonly bizDocNo?: string;
  readonly content: string;
  /** 上传成功后才填；上传没完成时表单不让提交。 */
  readonly attachmentIds?: readonly string[];
}

export interface UpdateFeedbackInput {
  readonly customerName?: string | null;
  readonly productName?: string | null;
  readonly model?: string | null;
  readonly batchNo?: string | null;
  readonly bizDocType?: FeedbackBizDocType | null;
  readonly bizDocNo?: string | null;
  readonly note?: string | null;
  readonly attachmentIds?: readonly string[];
  /** 加载表单时读到的附件标识；服务端按集合比对，不一致回 409 FEEDBACK_CONFLICT。 */
  readonly expectedAttachmentIds?: readonly string[];
}

export type DiscardReason = 'not-defect' | 'duplicate' | 'other';

/** S4 上传端点的响应：只有标识与文件元信息，没有内容地址。 */
export interface UploadedFeedbackFile {
  readonly id: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly size: number;
  /** 已清除的旧附件带这个值；新上传的没有。 */
  readonly purgedAt?: string | null;
}

function toList(payload: {
  data: FeedbackRow[];
  meta?: Record<string, unknown>;
}): FeedbackList {
  return {
    items: payload.data,
    total: (payload.meta?.total as number) ?? 0,
    page: (payload.meta?.page as number) ?? 1,
    pageSize: (payload.meta?.pageSize as number) ?? 20,
  };
}

/** 反馈单的读写客户端。新建走 `useSubmission` 拿幂等键，其余按端点契约不带键。 */
export class FeedbackClient {
  constructor(private readonly api: ApiClient) {}

  list(query: FeedbackListQuery = {}): Promise<FeedbackList> {
    return this.api
      .request<{ data: FeedbackRow[]; meta?: Record<string, unknown> }>({
        path: 'quality/feedbacks',
        query: Object.fromEntries(
          Object.entries(query).filter(([, value]) => value !== undefined && value !== ''),
        ),
      })
      .then(toList);
  }

  mine(query: FeedbackListQuery = {}): Promise<FeedbackList> {
    return this.api
      .request<{ data: FeedbackRow[]; meta?: Record<string, unknown> }>({
        path: 'quality/feedbacks/mine',
        query: Object.fromEntries(
          Object.entries(query).filter(([, value]) => value !== undefined && value !== ''),
        ),
      })
      .then(toList);
  }

  get(feedbackId: string): Promise<FeedbackRow> {
    return this.api
      .request<{ data: FeedbackRow }>({
        path: `quality/feedbacks/${encodeURIComponent(feedbackId)}`,
      })
      .then(({ data }) => data);
  }

  /** 提交人读自己那张反馈单的只读详情；别人的单服务端回 404。 */
  mineDetail(feedbackId: string): Promise<FeedbackRow> {
    return this.api
      .request<{ data: FeedbackRow }>({
        path: `quality/feedbacks/mine/${encodeURIComponent(feedbackId)}`,
      })
      .then(({ data }) => data);
  }

  create(input: CreateFeedbackInput, idempotencyKey?: string): Promise<FeedbackRow> {
    return this.api
      .request<{ data: FeedbackRow }>({
        path: 'quality/feedbacks',
        method: 'POST',
        ...(idempotencyKey
          ? { headers: { 'Idempotency-Key': idempotencyKey } }
          : {}),
        json: input,
      })
      .then(({ data }) => data);
  }

  update(feedbackId: string, input: UpdateFeedbackInput): Promise<FeedbackRow> {
    return this.api
      .request<{ data: FeedbackRow }>({
        path: `quality/feedbacks/${encodeURIComponent(feedbackId)}`,
        method: 'PATCH',
        json: input,
      })
      .then(({ data }) => data);
  }

  discard(feedbackId: string, reason: DiscardReason): Promise<FeedbackRow> {
    return this.api
      .request<{ data: FeedbackRow }>({
        path: `quality/feedbacks/${encodeURIComponent(feedbackId)}/discard`,
        method: 'POST',
        json: { reason },
      })
      .then(({ data }) => data);
  }


  /** 表单提交之前上传一个附件：multipart，字段名 `file`。类型与大小由服务端判定。 */
  async upload(file: File): Promise<UploadedFeedbackFile> {
    const body = new FormData();
    body.append('file', file);
    const result = await this.api.request<{ data: UploadedFeedbackFile }>({
      path: 'quality/feedback-files',
      method: 'POST',
      body,
    });
    return result.data;
  }

}
