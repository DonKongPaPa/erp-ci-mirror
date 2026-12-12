import { createEntityClient } from '#lib/entity-client';

/** 一条班次，与 R-025 的 `Shift` 逐列对应。跨天、休息时长由前端从起止算，响应里没有。 */
export interface Shift {
  readonly id: string;
  readonly title: string;
  readonly startMinute: number;
  readonly endMinute: number;
  readonly breakStartMinute: number | null;
  readonly breakEndMinute: number | null;
  readonly active: boolean;
  readonly sortOrder: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ShiftInput {
  readonly id: string;
  readonly title: string;
  readonly startMinute: number;
  readonly endMinute: number;
  readonly breakStartMinute?: number;
  readonly breakEndMinute?: number;
  readonly sortOrder?: number;
}

/** R-025 的六个端点：标准四动作走工厂，复制与启停是本页独有的。 */
export class ShiftsClient extends createEntityClient<
  Shift,
  ShiftInput,
  { title?: string; sortOrder?: number }
>('shifts') {
  /** D-050：建新的并停用旧的，服务端一个事务里完成；回来的仍是建出来的那一条。 */
  copyAndDeactivate(id: string, input: ShiftInput): Promise<Shift> {
    return this.api.request<Shift>({
      path: `shifts/${encodeURIComponent(id)}/copy`,
      method: 'POST',
      json: input,
    });
  }

  // 只有名称与排序能改：工厂的 update 入参已经收窄到这两个字段。

  deactivate(id: string): Promise<Shift> {
    return this.api.request<Shift>({
      path: `shifts/${encodeURIComponent(id)}/deactivate`,
      method: 'POST',
    });
  }

  activate(id: string): Promise<Shift> {
    return this.api.request<Shift>({
      path: `shifts/${encodeURIComponent(id)}/activate`,
      method: 'POST',
    });
  }
}
