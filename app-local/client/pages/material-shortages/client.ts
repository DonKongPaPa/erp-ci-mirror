import type { ApiClient } from '@nocobase/app-client';

import type { EntityPage } from '#components/erp/list-state';

/**
 * 缺料查询六条端点的客户端（R-019 波 3 加片二）。端点直接回对象或一页，
 * 没有 `{ data }` 外层；详情才带 products / lines，列表行没有。
 */
export type ShortageStatus = 'draft' | 'converted' | 'void';

export interface ShortageItemSummary {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unitCode: string;
}

export interface ShortageSummary {
  readonly id: string;
  readonly docNo: string;
  readonly queryDate: string;
  readonly status: ShortageStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ShortageProduct {
  readonly id: string;
  readonly productId: string;
  readonly sets: number;
  readonly lockedBomId: string;
  readonly lockedBomVersion: string;
  readonly item: ShortageItemSummary;
}

export interface ShortageLine {
  readonly id: string;
  readonly productRowId: string;
  readonly itemId: string;
  readonly sets: number;
  readonly demandQty: number;
  readonly onHandQty: number;
  readonly shortageQty: number;
  readonly selected: boolean;
  readonly purchaseRequestId: string | null;
  readonly item: ShortageItemSummary;
}

export interface ShortageView extends ShortageSummary {
  readonly products: readonly ShortageProduct[];
  readonly lines: readonly ShortageLine[];
}

export interface ShortageListQuery {
  readonly status?: ShortageStatus;
  readonly from?: string;
  readonly to?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface ShortageProductInput {
  /** 详情里读到的成品行标识；给了就沿用，新行不给。 */
  readonly id?: string;
  readonly productId: string;
  readonly sets: number;
}

export interface CreateShortageInput {
  readonly products: readonly ShortageProductInput[];
}

export interface UpdateShortageInput {
  readonly products?: readonly ShortageProductInput[];
  readonly selectedLineIds?: readonly string[];
}

export interface ConvertResult {
  readonly shortageQueryId: string;
  readonly purchaseRequestIds: readonly string[];
}

function searchOf(query: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  return search.toString();
}

export class MaterialShortagesClient {
  constructor(private readonly api: ApiClient) {}

  list(query: ShortageListQuery): Promise<EntityPage<ShortageSummary>> {
    return this.api.request<EntityPage<ShortageSummary>>({
      path: `material-shortages?${searchOf(query)}`,
    });
  }

  detail(id: string): Promise<ShortageView> {
    return this.api.request<ShortageView>({
      path: `material-shortages/${encodeURIComponent(id)}`,
    });
  }

  create(
    input: CreateShortageInput,
    signal?: AbortSignal,
  ): Promise<ShortageView> {
    return this.api.request<ShortageView>({
      path: 'material-shortages',
      method: 'POST',
      json: input,
      signal,
    });
  }

  /** 改草稿会全量重算 lines；勾选只发这次点中的行 id。 */
  update(
    id: string,
    input: UpdateShortageInput,
    signal?: AbortSignal,
  ): Promise<ShortageView> {
    return this.api.request<ShortageView>({
      path: `material-shortages/${encodeURIComponent(id)}`,
      method: 'PATCH',
      json: input,
      signal,
    });
  }

  convert(id: string, departmentId: string): Promise<ConvertResult> {
    return this.api.request<ConvertResult>({
      path: `material-shortages/${encodeURIComponent(id)}/convert`,
      method: 'POST',
      json: { departmentId },
    });
  }

  void(id: string, reason: string): Promise<ShortageView> {
    return this.api.request<ShortageView>({
      path: `material-shortages/${encodeURIComponent(id)}/void`,
      method: 'POST',
      json: { reason },
    });
  }
}
