import type { ApiClient } from '@nocobase/app-client';

/** 服务端 `FlowStageSchema` 的前端对应列；状态是 active / inactive，没有删除。 */
export interface FlowStage {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly sort: number;
  readonly status: 'active' | 'inactive';
  readonly updatedAt: string;
}

export type StageStatus = FlowStage['status'];

export interface CreateStageInput {
  readonly code: string;
  readonly name: string;
  readonly sort?: number;
}

export interface UpdateStageInput {
  readonly name?: string;
  readonly sort?: number;
  readonly status?: StageStatus;
}

/** 只调用服务端已有的三个端点，不造详情或删除请求。 */
export class FlowStagesClient {
  constructor(private readonly api: ApiClient) {}

  list(status?: StageStatus): Promise<{ items: readonly FlowStage[] }> {
    return this.api.request<{ items: readonly FlowStage[] }>({
      path: 'sales-flow-stages',
      ...(status === undefined ? {} : { query: { status } }),
    });
  }

  create(input: CreateStageInput): Promise<FlowStage> {
    return this.api.request<FlowStage>({
      path: 'sales-flow-stages',
      method: 'POST',
      json: input,
    });
  }

  update(id: string, input: UpdateStageInput): Promise<FlowStage> {
    return this.api.request<FlowStage>({
      path: `sales-flow-stages/${encodeURIComponent(id)}`,
      method: 'PATCH',
      json: input,
    });
  }
}
