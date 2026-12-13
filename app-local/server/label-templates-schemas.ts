import { z } from 'zod';

/** R019-07：标签模板的请求与响应形状；规则码由 provider 映射成 422。 */
export const LabelTemplateSchema = z.object({
  id: z.string(),
  name: z.string(),
  widthMm: z.number(),
  heightMm: z.number(),
  fields: z.array(z.string()),
  fontSize: z.enum(['small', 'medium', 'large']),
  isDefault: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const LabelTemplateListSchema = z.object({
  items: z.array(LabelTemplateSchema),
});

export const LabelTemplateParam = z.object({
  id: z.string().min(1).max(64),
});

export const CreateLabelTemplateBody = z.object({
  // 空名称也回 422 LABEL_TEMPLATE_NAME_TAKEN（provider 判），不落成 zod 的 400。
  name: z.string().trim().max(128),
  widthMm: z.number(),
  heightMm: z.number(),
  // 空数组、未知键与重复键都留给 provider 判：要回 422 LABEL_TEMPLATE_FIELDS_INVALID，
  // 不是 zod 的 400。
  fields: z.array(z.string().min(1).max(32)),
  // 字号不放进 zod 的 enum：不认识的字号要回 422 LABEL_TEMPLATE_FONT_INVALID，
  // 不是 zod 的 400。宽高与字段的规则码同理，范围校验在 provider。
  fontSize: z.string().min(1).max(16).optional(),
  isDefault: z.boolean().optional(),
});

export const UpdateLabelTemplateBody = z.object({
  name: z.string().trim().max(128).optional(),
  widthMm: z.number().optional(),
  heightMm: z.number().optional(),
  fields: z.array(z.string().min(1).max(32)).optional(),
  fontSize: z.string().min(1).max(16).optional(),
  isDefault: z.boolean().optional(),
});
