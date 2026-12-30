import type { ApiClient } from '@nocobase/app-client';

export type WechatGroupStatus = 'active' | 'disabled';

/** 对应表一行：只包含接口契约列出的七列，不带渠道、登记人、邮箱或手机号。 */
export interface WechatGroup {
  readonly id: string;
  readonly groupExternalId: string;
  readonly customerName: string;
  readonly status: WechatGroupStatus;
  readonly note: string | null;
  readonly updatedBy: string;
  readonly updatedAt: string;
}

/** 变更记录一行：只有五项，不带消息正文、昵称或微信号。 */
export interface WechatGroupChange {
  readonly field: string;
  readonly oldValue: string | null;
  readonly newValue: string | null;
  readonly changedBy: string;
  readonly changedAt: string;
}

export interface CreateWechatGroupInput {
  readonly groupExternalId: string;
  readonly customerName: string;
  readonly note: string | null;
}

export interface UpdateWechatGroupInput {
  readonly customerName?: string;
  readonly note?: string | null;
  readonly status?: WechatGroupStatus;
}

/** 只调用服务端已有的四个端点，不造额外请求。 */
export class WechatSettingsClient {
  constructor(private readonly api: ApiClient) {}

  async list(): Promise<readonly WechatGroup[]> {
    const { data } = await this.api.request<{ data: WechatGroup[] }>({
      path: 'quality/wechat-groups',
    });
    return data;
  }

  async changes(id: string): Promise<readonly WechatGroupChange[]> {
    const { data } = await this.api.request<{ data: WechatGroupChange[] }>({
      path: `quality/wechat-groups/${encodeURIComponent(id)}/changes`,
    });
    return data;
  }

  async create(input: CreateWechatGroupInput): Promise<WechatGroup> {
    const { data } = await this.api.request<{ data: WechatGroup }>({
      path: 'quality/wechat-groups',
      method: 'POST',
      json: input,
    });
    return data;
  }

  async update(
    id: string,
    patch: UpdateWechatGroupInput,
  ): Promise<WechatGroup> {
    const { data } = await this.api.request<{ data: WechatGroup }>({
      path: `quality/wechat-groups/${encodeURIComponent(id)}`,
      method: 'PATCH',
      json: patch,
    });
    return data;
  }
}
