import { z } from 'zod';

/** 对应表的状态取值；停用不删除。 */
export const WECHAT_GROUP_STATUSES = ['active', 'disabled'] as const;
export type WechatGroupStatus = (typeof WECHAT_GROUP_STATUSES)[number];

const groupExternalId = z.string().trim().min(1).max(128);
const customerName = z.string().trim().min(1).max(128);
const note = z.union([z.string().trim().min(1).max(2000), z.null()]);

export const CreateWechatGroupBody = z.object({
  groupExternalId,
  customerName,
  note: note.optional(),
});

export type CreateWechatGroupInput = z.infer<typeof CreateWechatGroupBody>;

/** 改客户名 / 备注 / 停用；空 body 由端点判 400 EMPTY_UPDATE。 */
export const UpdateWechatGroupBody = z.object({
  customerName: customerName.optional(),
  note: note.optional(),
  status: z.enum(WECHAT_GROUP_STATUSES).optional(),
});

export type UpdateWechatGroupInput = z.infer<typeof UpdateWechatGroupBody>;

export const WechatGroupListQuery = z.object({
  status: z.enum(WECHAT_GROUP_STATUSES).optional(),
  groupExternalId: groupExternalId.optional(),
});

export type WechatGroupListQueryInput = z.infer<typeof WechatGroupListQuery>;

export const WechatGroupSchema = z.object({
  id: z.string(),
  groupExternalId: z.string(),
  customerName: z.string(),
  status: z.enum(WECHAT_GROUP_STATUSES),
  note: z.string().nullable(),
  updatedBy: z.string(),
  updatedAt: z.string(),
});

export type WechatGroupView = z.infer<typeof WechatGroupSchema>;

export const WechatGroupChangeSchema = z.object({
  field: z.string(),
  oldValue: z.string().nullable(),
  newValue: z.string().nullable(),
  changedBy: z.string(),
  changedAt: z.string(),
});

export type WechatGroupChangeView = z.infer<typeof WechatGroupChangeSchema>;
