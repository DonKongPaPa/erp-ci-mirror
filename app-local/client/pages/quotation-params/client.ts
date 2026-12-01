import type { ApiClient } from '@nocobase/app-client';

import type { EntityPage } from '#components/erp/list-state';

/** R-022 复刻补齐第 7 条：报价参数，与端点逐列对应；`createdById` 服务端不回。 */
export type QuotationInputMode = 'manual' | 'auto';

export interface QuotationParam {
  readonly id: string;
  readonly name: string;
  readonly unit: string;
  readonly inputMode: QuotationInputMode;
  readonly minValue: number | null;
  readonly maxValue: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ParamListQuery {
  readonly q?: string;
  readonly inputMode?: QuotationInputMode;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface CreateParamBody {
  readonly name: string;
  readonly unit: string;
  readonly inputMode?: QuotationInputMode;
  readonly minValue?: number | null;
  readonly maxValue?: number | null;
}

export interface UpdateParamBody {
  readonly name?: string;
  readonly unit?: string;
  readonly inputMode?: QuotationInputMode;
  readonly minValue?: number | null;
  readonly maxValue?: number | null;
}

function searchOf(query: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  return search.toString();
}

/** 三条参数端点：列表、新建、修改。没有删除与单条详情。 */
export class QuotationParamClient {
  constructor(private readonly api: ApiClient) {}

  list(query: ParamListQuery): Promise<EntityPage<QuotationParam>> {
    return this.api.request<EntityPage<QuotationParam>>({
      path: `quotation-params?${searchOf(query)}`,
    });
  }

  create(input: CreateParamBody): Promise<QuotationParam> {
    return this.api.request<QuotationParam>({
      path: 'quotation-params',
      method: 'POST',
      json: input,
    });
  }

  update(id: string, input: UpdateParamBody): Promise<QuotationParam> {
    return this.api.request<QuotationParam>({
      path: `quotation-params/${encodeURIComponent(id)}`,
      method: 'PATCH',
      json: input,
    });
  }
}
