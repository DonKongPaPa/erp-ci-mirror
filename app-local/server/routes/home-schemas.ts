import { z } from 'zod';

/** R-086 复刻补齐（RS-HOM-001）：统计端点的查询与回包 schema。数量规则留在服务层。 */
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

export const FinanceStatsQuery = z.object({
  from: day.optional(),
  to: day.optional(),
});

export const FinanceStatsSchema = z.object({
  salesRevenue: z.number(),
  purchaseExpense: z.number(),
  currency: z.string(),
});

/**
 * RS-HOM-007：八个提醒页签固定编号（顺序同旧系统首页）。有数据来源的回行，
 * 没有口径所需数据源的页签回 noDataSource=true，由前端画「暂无数据来源」空态；
 * 「今天没数据」与「没有这种数据」必须分得开，不报错、不泄露行数。
 */
export const REMINDER_TAB_IDS = [
  'delivery', 'tasks', 'production', 'workOrders', 'operations',
  'expiring', 'expired', 'returns',
] as const;

export const HomeRemindersQuery = z.object({
  tab: z.enum(REMINDER_TAB_IDS),
  days: z.coerce.number().int().min(0).max(99).default(7),
});

/** 统一的行形状：只有编号、名称、对方、基准日、超期天数与链接，没有明细与联系方式。 */
export const HomeReminderRowSchema = z.object({
  id: z.string(),
  label: z.string(),
  party: z.string().nullable(),
  date: z.string(),
  overdueDays: z.number(),
  href: z.string(),
});

export const HomeRemindersSchema = z.object({
  items: z.array(HomeReminderRowSchema),
  total: z.number(),
  /** true = 该页签没有本口径的数据源；缺省 / false = 有数据源，只是今天没有行。 */
  noDataSource: z.boolean().optional(),
});
