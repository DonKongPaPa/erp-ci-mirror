import type { ApiClient } from '@nocobase/app-client';
import type { DocFile } from '#components/erp/doc-files';
import type { EntityPage } from '#components/erp/list-state';

/**
 * R-071 条目 10 / R-015：供应商报价的客户端类型与 API 包装。
 * 服务端的窄摘要照抄：供应商恰好 id / 编号 / 名称，物品恰好 id / 编号 / 名称 /
 * 规格 / 单位；联系人、电话、两个基准价服务端就不回，这里也不设字段。
 */
export interface SupplierRef {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface ItemRef {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unitCode: string | null;
}

export interface SupplierQuotationRow {
  readonly id: string;
  readonly quotationNo: string;
  readonly sourceKey: string | null;
  readonly supplierId: string;
  readonly itemId: string;
  readonly quoteMethod: string;
  readonly quoteDate: string;
  readonly validFrom: string | null;
  readonly validUntil: string | null;
  readonly taxIncludedPrice: number;
  readonly remark: string;
  readonly status: 'active' | 'void';
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SupplierQuotationListRow extends SupplierQuotationRow {
  readonly supplier: SupplierRef;
  readonly item: ItemRef;
}

export interface SupplierQuotationDetail extends SupplierQuotationListRow {
  readonly files: readonly DocFile[];
}

export interface CreateQuotationInput {
  readonly sourceKey?: string | null;
  readonly supplierId: string;
  readonly itemId: string;
  readonly quoteMethod?: string | null;
  readonly quoteDate?: string | null;
  readonly validFrom?: string | null;
  readonly validUntil?: string | null;
  readonly taxIncludedPrice: number;
  readonly remark?: string | null;
  readonly fileIds?: readonly string[];
}

export interface UpdateQuotationInput {
  readonly sourceKey?: string | null;
  readonly supplierId?: string;
  readonly itemId?: string;
  readonly quoteMethod?: string | null;
  readonly quoteDate?: string | null;
  readonly validFrom?: string | null;
  readonly validUntil?: string | null;
  readonly taxIncludedPrice?: number;
  readonly remark?: string | null;
  readonly fileIds?: readonly string[];
}

export class SupplierQuotationsClient {
  constructor(private readonly api: ApiClient) {}

  list(query: Readonly<Record<string, string | number | undefined>>): Promise<EntityPage<SupplierQuotationListRow>> {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== '') search.set(key, String(value));
    }
    return this.api.request<EntityPage<SupplierQuotationListRow>>({
      path: `supplier-quotations?${search.toString()}`,
    });
  }

  get(id: string): Promise<SupplierQuotationDetail> {
    return this.api.request<SupplierQuotationDetail>({
      path: `supplier-quotations/${encodeURIComponent(id)}`,
    });
  }

  create(input: CreateQuotationInput): Promise<SupplierQuotationDetail> {
    return this.api.request<SupplierQuotationDetail>({
      path: 'supplier-quotations',
      method: 'POST',
      json: input,
    });
  }

  update(id: string, input: UpdateQuotationInput): Promise<SupplierQuotationDetail> {
    return this.api.request<SupplierQuotationDetail>({
      path: `supplier-quotations/${encodeURIComponent(id)}`,
      method: 'PATCH',
      json: input,
    });
  }

  voidQuotation(id: string): Promise<SupplierQuotationDetail> {
    return this.api.request<SupplierQuotationDetail>({
      path: `supplier-quotations/${encodeURIComponent(id)}/void`,
      method: 'POST',
      json: {},
    });
  }
}
