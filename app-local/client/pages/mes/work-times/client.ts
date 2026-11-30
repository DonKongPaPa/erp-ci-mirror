import type { ApiClient } from '@nocobase/app-client';
import type { EntityPage } from '#components/erp/list-state';

/** 工作时间设置行：只回编码、工作日、工作时间与启用状态。 */
export interface WorkTimeRow {
  readonly id: string;
  readonly code: string;
  readonly workdays: string | null;
  readonly workTime: string | null;
  readonly active: boolean;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface WorkTimeInput {
  readonly code: string;
  readonly workdays?: string | null;
  readonly workTime?: string | null;
  readonly active?: boolean;
}

export class WorkTimesClient {
  constructor(private readonly api: ApiClient) {}

  list(query: { q?: string; page: number; pageSize: number }): Promise<EntityPage<WorkTimeRow>> {
    const params = new URLSearchParams({ active: 'all', page: String(query.page), pageSize: String(query.pageSize) });
    if (query.q) params.set('q', query.q);
    return this.api.request<EntityPage<WorkTimeRow>>({ path: `work-time-settings?${params}` });
  }

  create(input: WorkTimeInput): Promise<WorkTimeRow> {
    return this.api.request<WorkTimeRow>({ path: 'work-time-settings', method: 'POST', json: input });
  }

  update(id: string, input: Partial<WorkTimeInput>): Promise<WorkTimeRow> {
    return this.api.request<WorkTimeRow>({
      path: `work-time-settings/${encodeURIComponent(id)}`, method: 'PATCH', json: input,
    });
  }
}
