import { resolveAppUrl, type ApiClient } from '@nocobase/app-client';

/**
 * R-067 工艺文件的客户端契约（只读展示与五个既有端点）。
 *
 * 服务端保持原样：下载走 `/api/process-documents/:id/download` 逐次授权，
 * 不碰通用附件路由；上传先经 `doc-files` 拿到未绑定的 fileId，再交给版本端点。
 * 变更记录的列表端点由服务端片补，页面只约定这一条读路径。
 */
export const PROCESS_DOC_RESOURCE = {
  type: 'composite',
  id: 'processDocuments',
} as const;

export const PROCESS_DOC_CATEGORIES = [
  'drawing',
  'workInstruction',
  'toolingPlan',
  'other',
] as const;
export type ProcessDocCategory = (typeof PROCESS_DOC_CATEGORIES)[number];

export const PROCESS_DOC_CATEGORY_LABELS: Readonly<
  Record<ProcessDocCategory, string>
> = {
  drawing: 'processDocs.categories.drawing',
  workInstruction: 'processDocs.categories.workInstruction',
  toolingPlan: 'processDocs.categories.toolingPlan',
  other: 'processDocs.categories.other',
};

/** 近期变更页的读路径：服务端 #472 的 GET 端点（只回窄列，按变更时刻倒序）。 */
export const PROCESS_DOC_CHANGES_PATH = 'process-documents/changes';

export interface PersonRef {
  readonly userId: string;
  readonly name: string;
}

export interface ProcessDocumentView {
  readonly id: string;
  readonly itemId: string;
  readonly docKey: string;
  readonly category: ProcessDocCategory;
  readonly name: string;
  readonly version: number;
  readonly description: string | null;
  readonly status: 'active' | 'disabled';
  readonly item: { itemId: string; code: string; name: string };
  readonly uploader: PersonRef;
  readonly createdAt: string;
}

/** GET /process-documents/changes 的一行（服务端 #472 的 changeListItemSchema）。 */
export interface ProcessDocumentChangeView {
  readonly id: string;
  /** 指向变更后的那一版工艺文件。 */
  readonly documentId: string;
  readonly docKey: string;
  readonly version: number;
  readonly category: ProcessDocCategory;
  readonly name: string;
  readonly reason: string;
  /** 收件人快照，只回账号标识与姓名；没有邮箱、手机、部门。 */
  readonly recipients: readonly PersonRef[];
  readonly uploader: PersonRef;
  /** 只含标识与两个展示列的物料摘要，与 ProcessDocumentView.item 同一形状。 */
  readonly item: { itemId: string; code: string; name: string };
  readonly createdAt: string;
}

/**
 * 追加版本端点（POST /process-documents/:id/changes）的回包仍是写入时的记录形状，
 * 与上面的只读列表不同；页数不消费它，只保证类型不把两种形状混成一个。
 */
export interface AppendedProcessDocumentChange {
  readonly id: string;
  readonly processDocumentId: string;
  readonly fromVersion: number | null;
  readonly toVersion: number;
  readonly reason: string;
  readonly actor: PersonRef;
  readonly at: string;
  readonly recipients: readonly PersonRef[];
  readonly notificationsSent: number;
}

export interface CreateProcessDocumentInput {
  readonly itemId: string;
  readonly category: ProcessDocCategory;
  readonly name: string;
  readonly fileId: string;
  readonly docKey?: string;
  readonly description?: string;
}

export class ProcessDocumentsClient {
  constructor(private readonly api: ApiClient) {}

  create(input: CreateProcessDocumentInput, idempotencyKey: string) {
    return this.api.request<ProcessDocumentView>({
      path: 'process-documents',
      method: 'POST',
      json: input,
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  }

  appendChange(
    id: string,
    input: { reason: string; recipients: readonly PersonRef[] },
    idempotencyKey: string,
  ) {
    return this.api.request<AppendedProcessDocumentChange>({
      path: `process-documents/${encodeURIComponent(id)}/changes`,
      method: 'POST',
      json: input,
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  }

  disable(id: string, idempotencyKey: string) {
    return this.api.request<{ id: string; status: 'disabled' }>({
      path: `process-documents/${encodeURIComponent(id)}/disable`,
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  }

  /** 浏览器直链走同一会话的 cookie；响应头由端点设置为只作附件下载。 */
  downloadUrl(id: string): string {
    return resolveAppUrl(
      `/api/process-documents/${encodeURIComponent(id)}/download`,
    );
  }
}
