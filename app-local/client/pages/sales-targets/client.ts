import type { ApiClient } from '@nocobase/app-client';

/**
 * RS-SAL-037 / 038：员工目标的两条既有端点（GET /sales-targets、POST /sales-targets）。
 * 服务端分页上限 100，这里按页取全：一页年目标常有 12 × 人数 行，超过 100 行时
 * 只取第一页会把季度与全年算错。最多取 20 页（2000 条）后停下，避免异常数据打满请求。
 */
export type TargetPeriod = 'month' | 'quarter';
export type TargetMetric = 'amount' | 'qty';

export interface PersonRef {
  readonly userId: string;
  readonly name: string | null;
  readonly departmentId: string | null;
  readonly departmentName: string | null;
}

export interface SalesTarget {
  readonly id: string;
  readonly userId: string;
  readonly period: TargetPeriod;
  readonly periodKey: string;
  /** 没有 salesOrders.viewPrice 时响应里整个键都不出现。 */
  readonly targetAmount?: number;
  readonly targetQty: number;
  readonly user: PersonRef | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SalesTargetPage {
  readonly items: readonly SalesTarget[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface CreateSalesTargetInput {
  readonly userId: string;
  readonly period: 'month';
  readonly periodKey: string;
  readonly targetAmount: number;
  readonly targetQty: number;
}

const PAGE_SIZE = 100;
const MAX_PAGES = 20;

export class SalesTargetsClient {
  constructor(private readonly api: ApiClient) {}

  /** 按服务端已有的分页参数取全量；服务端已经按当前会话范围过滤。 */
  async listAll(): Promise<SalesTargetPage> {
    return await this.listPages({});
  }

  /** 编辑一条员工-年度时只取这个员工的目标；服务端仍会叠加会话范围。 */
  async listFor(userId: string): Promise<SalesTargetPage> {
    return await this.listPages({ userId });
  }

  private async listPages(
    fixed: Readonly<Record<string, string>>,
  ): Promise<SalesTargetPage> {
    const items: SalesTarget[] = [];
    let total = 0;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const result = await this.api.request<SalesTargetPage>({
        path: 'sales-targets',
        query: { ...fixed, page, pageSize: PAGE_SIZE },
      });
      items.push(...result.items);
      total = result.total;
      if (items.length >= total || result.items.length === 0) break;
    }
    return { items, total, page: 1, pageSize: items.length };
  }

  create(input: CreateSalesTargetInput): Promise<SalesTarget> {
    return this.api.request<SalesTarget>({
      path: 'sales-targets',
      method: 'POST',
      json: input,
    });
  }

  update(
    id: string,
    input: { targetAmount?: number; targetQty?: number },
  ): Promise<SalesTarget> {
    return this.api.request<SalesTarget>({
      path: `sales-targets/${encodeURIComponent(id)}`,
      method: 'PATCH',
      json: input,
    });
  }

  /**
   * 新建前核对同名期间：POST 一次只建一个月，没有批量端点也没有事务。
   * 先读一遍可见的目标，命中同一员工同一月的记录就整体拒绝，避免写到一半被 422 打断。
   */
  async findMonthConflicts(
    userIds: readonly string[],
    periodKeys: readonly string[],
  ): Promise<readonly SalesTarget[]> {
    const wantedUsers = new Set(userIds);
    const wantedKeys = new Set(periodKeys);
    const page = await this.listAll();
    return page.items.filter(
      (row) =>
        row.period === 'month' &&
        wantedUsers.has(row.userId) &&
        wantedKeys.has(row.periodKey),
    );
  }
}
