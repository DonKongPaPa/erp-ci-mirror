import { randomUUID } from 'node:crypto';

import type { Application } from '@nocobase/app-server/application';
import { databaseManagerToken, type DatabaseManager } from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';
import type { Knex } from 'knex';

import {
  departmentServiceToken,
  peopleQueryServiceToken,
  type DepartmentService,
  type PeopleQueryService,
} from './departments.js';

/**
 * R-086 第 8 条：销售流程阶段、员工目标与目标完成情况。
 *
 * 三张表（迁移 202612010053_sales_goals）：salesFlowStages / salesTargets /
 * salesTargetProgress。进度由既有销售收入与订单汇总，不另录。
 * 原则：先授权后读内容在路由层完成；这里只做规则与窄投影。
 * - 员工引用只回 { userId, name, departmentId, departmentName }，不回邮箱手机号；
 * - 读响应不回 createdById；
 * - 金额是否出现在响应由路由按 salesOrders.viewPrice 决定，这里只提供投影开关。
 * - 不提供删除：阶段停用走 status。
 */
export type SalesGoalRuleCode =
  | 'invalid'
  | 'not-found'
  | 'scope-forbidden'
  | 'stage-limit'
  | 'stage-duplicated'
  | 'stage-inactive'
  | 'target-duplicated'
  | 'period-invalid';

export class SalesGoalRuleError extends Error {
  public constructor(
    readonly code: SalesGoalRuleCode,
    readonly detail?: string,
  ) {
    super(detail ?? `Sales goal rule violated: ${code}`);
    this.name = 'SalesGoalRuleError';
  }
}

const fail = (code: SalesGoalRuleCode, detail?: string): never => {
  throw new SalesGoalRuleError(code, detail);
};

export const MAX_FLOW_STAGES = 15;
export const TARGET_PERIODS = ['month', 'quarter'] as const;
export type TargetPeriod = (typeof TARGET_PERIODS)[number];

export interface FlowStageView {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly sort: number;
  readonly status: string;
  readonly updatedAt: string;
}

/**
 * 员工引用。R028-02 起带部门标识与名称：员工目标页按部门筛选与显示，
 * 不能再靠人员选项端点枚举全体名单；部门信息与 PersonRef 的姓名同源、同暴露面。
 */
export interface PersonRef {
  readonly userId: string;
  readonly name: string | null;
  readonly departmentId: string | null;
  readonly departmentName: string | null;
}

export interface TargetView {
  readonly id: string;
  readonly userId: string;
  readonly period: TargetPeriod;
  readonly periodKey: string;
  readonly targetAmount?: number;
  readonly targetQty: number;
  readonly user: PersonRef | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ProgressView {
  readonly targetId: string;
  readonly userId: string;
  readonly user: PersonRef | null;
  readonly period: TargetPeriod;
  readonly periodKey: string;
  readonly targetAmount?: number;
  readonly actualAmount?: number;
  readonly actualQty: number;
  readonly completionRate: number | null;
  readonly updatedAt: string;
}

export interface Viewer {
  readonly userId: string;
  /** root 或持全部范围的角色看全部；销售 / 部门经理只看自己名下。 */
  readonly all: boolean;
}

export interface TargetListQuery {
  readonly period?: TargetPeriod;
  readonly periodKey?: string;
  readonly userId?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface ProgressQuery {
  readonly period?: TargetPeriod;
  readonly periodKey?: string;
  readonly userId?: string;
}

interface StageRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly sort: number;
  readonly status: string;
  readonly updated_at: string | Date;
}

interface TargetRow {
  readonly id: string;
  readonly user_id: string;
  readonly period: string;
  readonly period_key: string;
  readonly target_amount: string | number;
  readonly target_qty: string | number;
  readonly created_at: string | Date;
  readonly updated_at: string | Date;
}

interface ProgressRow extends TargetRow {
  readonly actual_amount: string | number | null;
  readonly actual_qty: string | number | null;
  readonly progress_updated_at: string | Date | null;
}

const iso = (value: string | Date | null | undefined): string =>
  value === null || value === undefined
    ? ''
    : value instanceof Date
      ? value.toISOString()
      : String(value);

const num = (value: string | number | null | undefined): number => {
  if (value === null || value === undefined) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const round2 = (value: number): number => Math.round(value * 100) / 100;

const clean = (value: string | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

/** 期间键的稳定格式：month = YYYY-MM，quarter = YYYY-Qn。 */
const periodKeyPattern = (period: TargetPeriod): RegExp =>
  period === 'month'
    ? /^\d{4}-(0[1-9]|1[0-2])$/u
    : /^\d{4}-[1-4]$/u;

export interface SalesGoalService {
  listStages(status?: string): Promise<readonly FlowStageView[]>;
  createStage(input: {
    code: string;
    name: string;
    sort?: number;
  }): Promise<FlowStageView>;
  updateStage(
    id: string,
    input: { name?: string; sort?: number; status?: string },
  ): Promise<FlowStageView>;
  listTargets(
    query: TargetListQuery,
    viewer: Viewer,
    withPrice: boolean,
  ): Promise<{ readonly items: readonly TargetView[]; readonly total: number }>;
  createTarget(
    input: {
      userId: string;
      period: TargetPeriod;
      periodKey: string;
      targetAmount: number;
      targetQty?: number;
    },
    /** 建目标的人；非 viewAll 只能给自己建。 */
    actor: Viewer,
  ): Promise<TargetView>;
  updateTarget(
    id: string,
    input: { targetAmount?: number; targetQty?: number },
    viewer: Viewer,
    withPrice: boolean,
  ): Promise<TargetView>;
  progress(
    query: ProgressQuery,
    viewer: Viewer,
    withPrice: boolean,
  ): Promise<readonly ProgressView[]>;
}

export class SalesGoalServiceImpl implements SalesGoalService {
  private readonly database: DatabaseManager;
  private readonly people: PeopleQueryService;
  private readonly departments: DepartmentService;

  public constructor(
    database: DatabaseManager,
    people: PeopleQueryService,
    departments: DepartmentService,
  ) {
    this.database = database;
    this.people = people;
    this.departments = departments;
  }

  private async knex(): Promise<Knex> {
    return await this.database.connection().client<Knex>();
  }

  /**
   * 姓名走共用的账号读服务，只取 id / name / username 三列（R-028：邮箱根本不进查询）。
   * 部门取主部门与名称；没有账号的行不出现（personRef 回 null），不回邮箱手机号。
   */
  private async personRefs(ids: readonly string[]): Promise<Map<string, PersonRef>> {
    const result = new Map<string, PersonRef>();
    if (ids.length === 0) return result;
    const people = await this.people.byIds(ids);
    const primary = await Promise.all(
      ids.map(async (id) => ({
        userId: id,
        departmentId: await this.departments.primaryDepartmentOf(id),
      })),
    );
    const titles = await this.departments.titlesByIds(
      [
        ...new Set(
          primary
            .map((entry) => entry.departmentId)
            .filter((id): id is string => id !== null),
        ),
      ],
    );
    const byUser = new Map(
      primary.map((entry) => [entry.userId, entry.departmentId] as const),
    );
    for (const person of people) {
      const departmentId = byUser.get(person.id) ?? null;
      result.set(person.id, {
        userId: person.id,
        name: person.name ?? null,
        departmentId,
        departmentName:
          departmentId === null ? null : (titles[departmentId] ?? null),
      });
    }
    return result;
  }

  private personRef(
    userId: string,
    refs: Map<string, PersonRef>,
  ): PersonRef | null {
    return refs.get(userId) ?? null;
  }

  private stageView(row: StageRow): FlowStageView {
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      sort: row.sort,
      status: row.status,
      updatedAt: iso(row.updated_at),
    };
  }

  public async listStages(status?: string): Promise<readonly FlowStageView[]> {
    const knex = await this.knex();
    let query = knex('sales_flow_stages').select(
      'id', 'code', 'name', 'sort', 'status', 'updated_at',
    );
    if (status === 'active' || status === 'inactive') {
      query = query.where('status', status);
    }
    const rows = await query.orderBy('sort', 'asc').orderBy('code', 'asc');
    return (rows as readonly StageRow[]).map((row) => this.stageView(row));
  }

  public async createStage(input: {
    code: string;
    name: string;
    sort?: number;
  }): Promise<FlowStageView> {
    const knex = await this.knex();
    const code = clean(input.code);
    const name = clean(input.name);
    if (code === null || name === null) return fail('invalid', 'code/name');
    const count = await knex('sales_flow_stages')
      .count<{ count: string | number }[]>('id as count')
      .first();
    if (Number(count?.count ?? 0) >= MAX_FLOW_STAGES) {
      return fail('stage-limit', String(MAX_FLOW_STAGES));
    }
    const duplicated = await knex('sales_flow_stages')
      .select('id')
      .where('code', code)
      .first<{ id: string }>();
    if (duplicated !== undefined) return fail('stage-duplicated', code);
    const now = new Date();
    const row: StageRow = {
      id: randomUUID(),
      code,
      name,
      sort: input.sort ?? Number(count?.count ?? 0) + 1,
      status: 'active',
      updated_at: now,
    };
    await knex('sales_flow_stages').insert({
      id: row.id,
      code: row.code,
      name: row.name,
      sort: row.sort,
      status: row.status,
      updated_at: now,
    });
    return this.stageView(row);
  }

  public async updateStage(
    id: string,
    input: { name?: string; sort?: number; status?: string },
  ): Promise<FlowStageView> {
    const knex = await this.knex();
    const found = await knex('sales_flow_stages')
      .select('id', 'code', 'name', 'sort', 'status', 'updated_at')
      .where('id', id)
      .first<StageRow>();
    if (found === undefined) return fail('not-found', id);
    const name = input.name === undefined ? found.name : clean(input.name);
    if (name === null) return fail('invalid', 'name');
    const status = input.status ?? found.status;
    if (status !== 'active' && status !== 'inactive') {
      return fail('invalid', 'status');
    }
    const sort = input.sort ?? found.sort;
    if (!Number.isInteger(sort) || sort < 0) return fail('invalid', 'sort');
    const updatedAt = new Date();
    await knex('sales_flow_stages')
      .where('id', id)
      .update({ name, sort, status, updated_at: updatedAt });
    return this.stageView({
      ...found,
      name,
      sort,
      status,
      updated_at: updatedAt,
    });
  }

  private targetView(
    row: TargetRow,
    refs: Map<string, PersonRef>,
    withPrice: boolean,
  ): TargetView {
    const base = {
      id: row.id,
      userId: row.user_id,
      period: row.period as TargetPeriod,
      periodKey: row.period_key,
      targetQty: num(row.target_qty),
      user: this.personRef(row.user_id, refs),
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
    };
    return withPrice
      ? { ...base, targetAmount: round2(num(row.target_amount)) }
      : base;
  }

  public async listTargets(
    query: TargetListQuery,
    viewer: Viewer,
    withPrice: boolean,
  ): Promise<{ readonly items: readonly TargetView[]; readonly total: number }> {
    const knex = await this.knex();
    const base = knex('sales_targets').select(
      'id', 'user_id', 'period', 'period_key', 'target_amount', 'target_qty',
      'created_at', 'updated_at',
    );
    if (!viewer.all) void base.where('user_id', viewer.userId);
    if (query.period !== undefined) void base.where('period', query.period);
    if (query.periodKey !== undefined) void base.where('period_key', query.periodKey);
    if (query.userId !== undefined) void base.where('user_id', query.userId);
    const counted = (await knex('sales_targets')
      .count('id as count')
      .first()
      .modify((builder) => {
        if (!viewer.all) void builder.where('user_id', viewer.userId);
        if (query.period !== undefined) void builder.where('period', query.period);
        if (query.periodKey !== undefined) void builder.where('period_key', query.periodKey);
        if (query.userId !== undefined) void builder.where('user_id', query.userId);
      })) as { count: string | number } | undefined;
    const rows = await base
      .orderBy('period_key', 'desc')
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    const typed = rows as readonly TargetRow[];
    const refs = await this.personRefs(typed.map((row) => row.user_id));
    return {
      items: typed.map((row) => this.targetView(row, refs, withPrice)),
      total: Number(counted?.count ?? 0),
    };
  }

  public async createTarget(
    input: {
      userId: string;
      period: TargetPeriod;
      periodKey: string;
      targetAmount: number;
      targetQty?: number;
    },
    actor: Viewer,
  ): Promise<TargetView> {
    const userId = clean(input.userId);
    if (userId === null) return fail('invalid', 'userId');
    // 非 viewAll 只能给自己建：不做这一步，销售可以给任意员工写目标而 view 又只回本人。
    if (!actor.all && userId !== actor.userId) {
      return fail('scope-forbidden', userId);
    }
    if (!TARGET_PERIODS.includes(input.period)) return fail('period-invalid', input.period);
    const periodKey = clean(input.periodKey);
    if (periodKey === null || !periodKeyPattern(input.period).test(periodKey)) {
      return fail('invalid', 'periodKey');
    }
    if (!Number.isFinite(input.targetAmount) || input.targetAmount < 0) {
      return fail('invalid', 'targetAmount');
    }
    const targetQty = input.targetQty ?? 0;
    if (!Number.isFinite(targetQty) || targetQty < 0) return fail('invalid', 'targetQty');
    const knex = await this.knex();
    const employee = await knex('employees')
      .select('id')
      .where('user_id', userId)
      .first<{ id: string }>();
    if (employee === undefined) return fail('invalid', 'userId');
    const duplicated = await knex('sales_targets')
      .select('id')
      .where({ user_id: userId, period: input.period, period_key: periodKey })
      .first<{ id: string }>();
    if (duplicated !== undefined) return fail('target-duplicated', periodKey);
    const now = new Date();
    const row: TargetRow = {
      id: randomUUID(),
      user_id: userId,
      period: input.period,
      period_key: periodKey,
      target_amount: input.targetAmount,
      target_qty: targetQty,
      created_at: now,
      updated_at: now,
    };
    await knex('sales_targets').insert({
      id: row.id,
      user_id: row.user_id,
      period: row.period,
      period_key: row.period_key,
      target_amount: row.target_amount,
      target_qty: row.target_qty,
      created_by_id: actor.userId,
      created_at: now,
      updated_at: now,
    });
    const refs = await this.personRefs([userId]);
    return this.targetView(row, refs, true);
  }

  public async updateTarget(
    id: string,
    input: { targetAmount?: number; targetQty?: number },
    viewer: Viewer,
    withPrice: boolean,
  ): Promise<TargetView> {
    const knex = await this.knex();
    const found = await knex('sales_targets')
      .select('id', 'user_id', 'period', 'period_key', 'target_amount', 'target_qty',
        'created_at', 'updated_at')
      .where('id', id)
      .first<TargetRow>();
    if (found === undefined) return fail('not-found', id);
    // 非 viewAll 只能改自己的目标；先按 id 查到再判范围，明确回 403 而不是把他人目标伪装成 404。
    if (!viewer.all && found.user_id !== viewer.userId) {
      return fail('scope-forbidden', id);
    }
    const targetAmount = input.targetAmount ?? num(found.target_amount);
    const targetQty = input.targetQty ?? num(found.target_qty);
    if (!Number.isFinite(targetAmount) || targetAmount < 0) {
      return fail('invalid', 'targetAmount');
    }
    if (!Number.isFinite(targetQty) || targetQty < 0) return fail('invalid', 'targetQty');
    const updatedAt = new Date();
    await knex('sales_targets')
      .where('id', id)
      .update({ target_amount: targetAmount, target_qty: targetQty, updated_at: updatedAt });
    const refs = await this.personRefs([found.user_id]);
    return this.targetView(
      { ...found, target_amount: targetAmount, target_qty: targetQty, updated_at: updatedAt },
      refs,
      withPrice,
    );
  }

  /** 完成额 / 完成率按期间汇总进度表；完成率只算金额（期间口径未拍，先用最小集合）。 */
  public async progress(
    query: ProgressQuery,
    viewer: Viewer,
    withPrice: boolean,
  ): Promise<readonly ProgressView[]> {
    const knex = await this.knex();
    const base = knex('sales_targets as t')
      .leftJoin('sales_target_progress as p', function () {
        void this.on('p.target_id', '=', 't.id').andOn(
          'p.period_key', '=', 't.period_key',
        );
      })
      .select(
        't.id as id', 't.user_id as user_id', 't.period as period',
        't.period_key as period_key', 't.target_amount as target_amount',
        't.target_qty as target_qty', 't.created_at as created_at',
        't.updated_at as updated_at', 'p.actual_amount as actual_amount',
        'p.actual_qty as actual_qty', 'p.updated_at as progress_updated_at',
      );
    if (!viewer.all) void base.where('t.user_id', viewer.userId);
    if (query.period !== undefined) void base.where('t.period', query.period);
    if (query.periodKey !== undefined) void base.where('t.period_key', query.periodKey);
    if (query.userId !== undefined) void base.where('t.user_id', query.userId);
    const rows = await base.orderBy('t.period_key', 'desc');
    const typed = rows as readonly ProgressRow[];
    const refs = await this.personRefs(typed.map((row) => row.user_id));
    return typed.map((row) => {
      const targetAmount = num(row.target_amount);
      const actualAmount = num(row.actual_amount);
      const rate = targetAmount === 0
        ? null
        : round2((actualAmount / targetAmount) * 100);
      return {
        targetId: row.id,
        userId: row.user_id,
        user: this.personRef(row.user_id, refs),
        period: row.period as TargetPeriod,
        periodKey: row.period_key,
        actualQty: num(row.actual_qty),
        completionRate: rate,
        updatedAt: iso(row.progress_updated_at ?? row.updated_at),
        ...(withPrice
          ? { targetAmount: round2(targetAmount), actualAmount: round2(actualAmount) }
          : {}),
      };
    });
  }
}

export const salesGoalServiceToken: ServiceToken<SalesGoalService> =
  createServiceToken<SalesGoalService>('app/sales-goals');

export default class SalesGoalsProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.sales-goals';

  public override register(): void {
    this.app.container.singleton(salesGoalServiceToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      const people = this.app.container.resolve(peopleQueryServiceToken);
      const departments = this.app.container.resolve(departmentServiceToken);
      return new SalesGoalServiceImpl(database, people, departments);
    });
  }
}
