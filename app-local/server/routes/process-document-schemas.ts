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

/** reason 是唯一被读取的键；缺失与空白由端点按规则码拒绝，不交给通用输入校验。 */
export const CreateProcessDocumentChangeBody = z.object({
  reason: z.string().optional(),
});

export const ListProcessDocumentsQuery = z.object({
  itemId: z.string().optional(),
  category: category.optional(),
  status: z.enum(['active', 'disabled', 'all']).optional().default('active'),
  docKey: z.string().optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(20),
});
