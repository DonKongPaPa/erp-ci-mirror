import { z } from 'zod';

import { PROCESS_DOC_CATEGORIES } from '../providers/process-documents.js';

const category = z.enum(PROCESS_DOC_CATEGORIES);

export const ProcessDocumentIdParam = z.object({
  id: z.string().min(1),
});

/** 新建文件时省略 docKey（服务端生成）；追加版本时给出同一物料已有的键。 */
export const CreateProcessDocumentBody = z.object({
  itemId: z.string().min(1).max(64),
  category,
  name: z.string().min(1).max(255),
  fileId: z.string().min(1).max(64),
  docKey: z.string().min(1).max(64).optional(),
  description: z.string().max(500).optional(),
});

/** reason 的缺失与空白由端点按规则码拒绝，不交给通用输入校验。 */
export const CreateProcessDocumentChangeBody = z.object({
  reason: z.string().optional(),
  /**
   * 显式收件人：每项是账号标识。去重后最多 20 个、账号必须存在由服务层校验，
   * 这样「去重后」的限制和稳定规则码都不靠通用输入校验。缺省表示沿用既有解析。
   */
  recipients: z.array(z.string().min(1)).optional(),
});

export const ListProcessDocumentsQuery = z.object({
  itemId: z.string().optional(),
  category: category.optional(),
  status: z.enum(['active', 'disabled', 'all']).optional().default('active'),
  docKey: z.string().optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(20),
});

/** 「近期变更」只读列表：from/to 落在变更时刻上，分页上限与列表端点一致。 */
export const ListProcessDocumentChangesQuery = z.object({
  itemId: z.string().optional(),
  category: category.optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(20),
});
