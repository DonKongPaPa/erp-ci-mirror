import type { AppPluginApplication } from '@nocobase/app-server/plugins';
import type {
  FilterBuilder,
  RepositoryOperations,
  RepositoryRecord,
} from '@nocobase/db';
import { ServiceProvider } from '@nocobase/service-provider';
import {
  createServiceToken,
  type ServiceToken,
} from '@nocobase/service-provider';
import { z } from 'zod';

import type { DraftingStats } from './quality-drafting.js';
import {
  ModelNotConfiguredError,
  type QualityModelGateway,
} from './quality-model-gateway.js';

/**
 * R-004：问答服务的两个内部聚合与两步模型环。
 *
 * 出外面靠类型层消除：下面三个公开返回类型的字段清单就是能出网的全部 —— 没有消息
 * 正文、发件人、联系方式、邮箱、手机号、账号 id、用户名。经办人只有 A1 这样的代号，
 * 代号到姓名的映射由服务端在响应里解析，不进模型上下文。
 *
 * 服务不知道调用方是谁：带范围的仓储由端点从 `authorizeFqc('view')` 一次取出绑好再传进来。
 */

export const dateStringSchema = z.string().regex(
  /^\d{4}-\d{2}-\d{2}$/u,
  'Expected YYYY-MM-DD',
);

export const AskQuestionSchema = z.string().trim().min(1).max(500);

export interface AskDateRange {
  readonly from?: string;
  readonly to?: string;
}

export interface TicketStatsResult {
  readonly range: { from: string | null; to: string | null };
  readonly total: number;
  readonly byState: {
    readonly open: number;
    readonly in_progress: number;
    readonly resolved: number;
    readonly closed: number;
    readonly reopened: number;
  };
  readonly byDepartment: readonly { departmentTitle: string; count: number }[];
  readonly byAssignee: readonly { key: string; count: number }[];
  readonly unassigned: number;
}

/** 代填效果就是 R-002 的返回；它的字段全是聚合数字。 */
export type DraftingStatsResult = DraftingStats;

export interface AskAssignee {
  readonly key: string;
  /** 服务端解析出的姓名，解析不到给中性占位；只在响应里出现，不发模型。 */
  readonly name: string;
}

export interface AskResult {
  readonly answer: string;
  readonly ticketStats?: TicketStatsResult;
  readonly draftingStats?: DraftingStatsResult;
  readonly assignees?: readonly AskAssignee[];
}

/**
 * 聚合的内部产物：`assigneeIdsByKey` 只在服务端用于把 A1 解析成姓名，
 * 它不是 `TicketStatsResult` 的字段，绝不出网、不进响应。
 */
export interface TicketStatsComputed {
  readonly public: TicketStatsResult;
  readonly assigneeIdsByKey: ReadonlyMap<string, string>;
}

export interface TicketStatsSources {
  readonly tickets: RepositoryOperations<RepositoryRecord>;
  readonly departmentTitlesByIds: (
    ids: readonly string[],
  ) => Promise<Readonly<Record<string, string>>>;
  readonly range?: { from: Date; to: Date };
}

const UNKNOWN_NAME = '—';
const STATES = ['open', 'in_progress', 'resolved', 'closed', 'reopened'] as const;

interface TicketStatsRow {
  readonly id: string;
  readonly state: string | null;
  readonly departmentId: string | null;
  readonly assigneeId: string | null;
}

/** 工单分布：只回数字、部门名称与经办人代号；标识不出这个函数。 */
export async function computeTicketStats(
  sources: TicketStatsSources,
): Promise<TicketStatsComputed> {
  const rows = (await sources.tickets.findMany({
    ...(sources.range === undefined
      ? {}
      : {
          filter: (filter: FilterBuilder) =>
            filter.date('createdAt').between([sources.range!.from, sources.range!.to]),
        }),
  })) as unknown as TicketStatsRow[];

  const byState: Record<(typeof STATES)[number], number> = {
    open: 0,
    in_progress: 0,
    resolved: 0,
    closed: 0,
    reopened: 0,
  };
  const departmentCounts = new Map<string, number>();
  const assigneeCounts = new Map<string, number>();
  let unassigned = 0;
  for (const row of rows) {
    if (row.state !== null && (STATES as readonly string[]).includes(row.state)) {
      byState[row.state as (typeof STATES)[number]] += 1;
    }
    if (row.departmentId !== null && row.departmentId !== '') {
      departmentCounts.set(
        row.departmentId,
        (departmentCounts.get(row.departmentId) ?? 0) + 1,
      );
    }
    if (row.assigneeId !== null && row.assigneeId !== '') {
      assigneeCounts.set(
        row.assigneeId,
        (assigneeCounts.get(row.assigneeId) ?? 0) + 1,
      );
    } else {
      unassigned += 1;
    }
  }

  const departmentIds = [...departmentCounts.keys()];
  const titles =
    departmentIds.length === 0
      ? {}
      : await sources.departmentTitlesByIds(departmentIds);
  const byDepartment = [...departmentCounts.entries()]
    .map(([id, count]) => ({
      departmentTitle: titles[id] ?? UNKNOWN_NAME,
      count,
    }))
    .sort((a, b) => b.count - a.count || a.departmentTitle.localeCompare(b.departmentTitle));

  // 计数降序、同计数按 assigneeId 升序，依次编 A1..An；id 只留在这个 map 里。
  const ordered = [...assigneeCounts.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  const assigneeIdsByKey = new Map<string, string>();
  const byAssignee = ordered.map(([id, count], index) => {
    const key = `A${String(index + 1)}`;
    assigneeIdsByKey.set(key, id);
    return { key, count };
  });

  return {
    public: {
      range: {
        from: sources.range?.from.toISOString().slice(0, 10) ?? null,
        to: sources.range?.to.toISOString().slice(0, 10) ?? null,
      },
      total: rows.length,
      byState,
      byDepartment,
      byAssignee,
      unassigned,
    },
    assigneeIdsByKey,
  };
}

/** 第一步：在「直答」与「点名聚合」之间选一个，至多点两个聚合。 */
export const PlanSchema = z
  .object({
    action: z.enum(['answer', 'stats']),
    answer: z.string().min(1).max(2000).optional(),
    tools: z.array(z.enum(['fqc.ticket_stats', 'fqc.drafting_stats'])).max(2).optional(),
    args: z
      .object({ from: dateStringSchema.optional(), to: dateStringSchema.optional() })
      .optional(),
  })
  .superRefine((plan, ctx) => {
    if (plan.action === 'answer') {
      if (plan.answer === undefined || plan.tools !== undefined || plan.args !== undefined) {
        ctx.addIssue({ code: 'custom', message: 'answer requires answer only' });
      }
      return;
    }
    if (plan.answer !== undefined || plan.tools === undefined || plan.tools.length === 0) {
      ctx.addIssue({ code: 'custom', message: 'stats requires tools and no answer' });
    }
  });

/** 第二步：按聚合数字成文。 */
export const AnswerSchema = z.object({ answer: z.string().min(1).max(2000) });

/** 四规则 system prompt：第一步与第二步逐字共用。 */
export const ASK_SYSTEM = [
  '可用数据只有两类聚合：工单分布（总数、五个状态、责任部门名称、经办人代号 A1..An、未指派数）与代填效果（草稿总数、引擎、回落原因、脱敏数、确认数、类别与严重度一致数）；区间口径见聚合的 range/from/to。数据里没有的维度就明说没有，不许编造。',
  '数字只能来自聚合数据；数据里没有的就明说没有，不许编造数字。',
  '提到经办人只能用 A1 这样的代号，不出现姓名、账号、用户名。',
  '回答里不出现账号 id、用户名、邮箱、手机号，不复述客户正文。',
].join('\n');

/** 问答服务不自己记用量：`source` 由调用方固定传 `fqc.ask`。 */
const SOURCE = 'fqc.ask';

export type AskFailureCode =
  | 'INVALID_OUTPUT'
  | 'MODEL_ERROR'
  | 'TIMEOUT'
  | 'MODEL_NOT_CONFIGURED';

export class AskServiceError extends Error {
  override readonly name = 'AskServiceError';
  constructor(readonly code: AskFailureCode) {
    super(code);
  }
}

export interface AskDeps {
  readonly gateway: () => QualityModelGateway | null;
  readonly ticketStats: (
    range?: { from: Date; to: Date },
  ) => Promise<TicketStatsComputed>;
  readonly draftingStats: (
    range: { from: Date; to: Date },
  ) => Promise<DraftingStatsResult>;
  readonly namesOf: (
    ids: readonly string[],
  ) => Promise<ReadonlyMap<string, string | null>>;
}

export interface QualityAskServiceOptions {
  /** 十五秒总预算；测试可缩短以验超时，不设上限以外的语义。 */
  readonly budgetMs?: number;
}

const MAX_RANGE_MS = 365 * 24 * 60 * 60 * 1000;

function rangeOf(args: { from?: string; to?: string } | undefined) {
  if (args === undefined || (args.from === undefined && args.to === undefined)) {
    return undefined;
  }
  const from = args.from === undefined ? new Date(0) : new Date(`${args.from}T00:00:00.000Z`);
  const to = args.to === undefined ? new Date(8.64e15) : new Date(`${args.to}T00:00:00.000Z`);
  if (
    Number.isNaN(from.getTime()) ||
    Number.isNaN(to.getTime()) ||
    from.getTime() > to.getTime() ||
    to.getTime() - from.getTime() > MAX_RANGE_MS
  ) {
    throw new AskServiceError('INVALID_OUTPUT');
  }
  return { from, to };
}

/** 代填聚合的口径照 R-002；没有区间时取全部。 */
const ALL_TIME = { from: new Date(0), to: new Date(8.64e15) };

export class QualityAskService {
  constructor(private readonly options: QualityAskServiceOptions = {}) {}

  async ask(question: string, deps: AskDeps): Promise<AskResult> {
    const controller = new AbortController();
    const budget = this.options.budgetMs ?? 15_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new AskServiceError('TIMEOUT'));
      }, budget);
    });
    const work = (async (): Promise<AskResult> => {
      const gateway = deps.gateway();
      if (gateway === null) {
        throw new AskServiceError('MODEL_NOT_CONFIGURED');
      }
      const call = async (prompt: string): Promise<unknown> => {
        let text: string;
        try {
          const result = await gateway.generate({
            system: ASK_SYSTEM,
            prompt,
            source: SOURCE,
            maxOutputTokens: 1024,
            signal: controller.signal,
          });
          text = result.text;
        } catch (error) {
          if (controller.signal.aborted || error instanceof AskServiceError) throw error;
          if (error instanceof ModelNotConfiguredError) {
            throw new AskServiceError('MODEL_NOT_CONFIGURED');
          }
          throw new AskServiceError('MODEL_ERROR');
        }
        try {
          return JSON.parse(text) as unknown;
        } catch {
          throw new AskServiceError('INVALID_OUTPUT');
        }
      };

      const planRaw = await call(question);
      const plan = PlanSchema.safeParse(planRaw);
      if (!plan.success) throw new AskServiceError('INVALID_OUTPUT');

      if (plan.data.action === 'answer') {
        return { answer: plan.data.answer! };
      }

      const range = rangeOf(plan.data.args);
      // 构造期用可变形状，返回时收窄回只读的 AskResult。
      type Mutable<T> = { -readonly [P in keyof T]: T[P] };
      const result: Mutable<AskResult> = { answer: '' };
      const outbound: Record<string, unknown> = {};
      if (plan.data.tools!.includes('fqc.ticket_stats')) {
        const computed = await deps.ticketStats(range);
        result.ticketStats = computed.public;
        outbound.ticketStats = computed.public;
        if (computed.public.byAssignee.length > 0) {
          const ids = [...computed.assigneeIdsByKey.values()];
          const names = await deps.namesOf(ids);
          result.assignees = computed.public.byAssignee.map((row) => ({
            key: row.key,
            name: names.get(computed.assigneeIdsByKey.get(row.key) ?? '') ?? UNKNOWN_NAME,
          }));
        }
      }
      if (plan.data.tools!.includes('fqc.drafting_stats')) {
        const stats = await deps.draftingStats(range ?? ALL_TIME);
        result.draftingStats = stats;
        outbound.draftingStats = stats;
      }

      const composedRaw = await call(
        `${question}\n\n聚合数据（JSON，仅数字与代号）：\n${JSON.stringify(outbound)}`,
      );
      const composed = AnswerSchema.safeParse(composedRaw);
      if (!composed.success) throw new AskServiceError('INVALID_OUTPUT');
      result.answer = composed.data.answer;
      return result;
    })();
    try {
      return await Promise.race([work, deadline]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      // 提前成功或超时时，另一边的 rejection 都不能变成未处理的 promise 拒绝。
      deadline.catch(() => undefined);
      work.catch(() => undefined);
    }
  }
}

export function createQualityAskService(
  options: QualityAskServiceOptions = {},
): QualityAskService {
  return new QualityAskService(options);
}

export const qualityAskToken: ServiceToken<QualityAskService> =
  createServiceToken<QualityAskService>('app/quality-ask');

export default class QualityAskProvider extends ServiceProvider<AppPluginApplication> {
  readonly name = 'app.quality-ask';

  override register(): void {
    // 测试在启动前把缩短预算的服务绑进容器；容器不允许覆盖，看到已绑定就不绑真的。
    if (this.app.container.has(qualityAskToken)) {
      return;
    }
    this.app.container.singleton(qualityAskToken, () => createQualityAskService());
  }
}
