import type { ApiClient } from '@nocobase/app-client';

import type { DocFile } from '#components/erp/doc-files';
import type { EntityPage } from '#components/erp/list-state';

/** R-022 复刻补齐第 7 条：报价公式，与端点逐列对应；`createdById` 服务端不回。 */
export interface FormulaItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unitCode: string;
}

export interface QuotationFormula {
  readonly id: string;
  readonly name: string;
  readonly itemId: string | null;
  readonly item: FormulaItem | null;
  readonly resultCode: string;
  readonly decimalPlaces: string;
  readonly expression: string | null;
  readonly remark: string | null;
  readonly files: readonly DocFile[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface FormulaListQuery {
  readonly q?: string;
  readonly itemId?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface CreateFormulaBody {
  readonly name: string;
  readonly itemId?: string | null;
  readonly resultCode: string;
  readonly decimalPlaces: string;
  readonly expression?: string | null;
  readonly remark?: string | null;
  readonly fileIds?: readonly string[];
}

export interface UpdateFormulaBody {
  readonly name?: string;
  readonly itemId?: string | null;
  readonly resultCode?: string;
  readonly decimalPlaces?: string;
  readonly expression?: string | null;
  readonly remark?: string | null;
  readonly fileIds?: readonly string[];
}

function searchOf(query: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  return search.toString();
}

/** 四条公式端点：列表、新建、修改、只读预览。没有删除与单条详情。 */
export class QuotationFormulaClient {
  constructor(private readonly api: ApiClient) {}

  list(query: FormulaListQuery): Promise<EntityPage<QuotationFormula>> {
    return this.api.request<EntityPage<QuotationFormula>>({
      path: `quotation-formulas?${searchOf(query)}`,
    });
  }

  create(input: CreateFormulaBody): Promise<QuotationFormula> {
    return this.api.request<QuotationFormula>({
      path: 'quotation-formulas',
      method: 'POST',
      json: input,
    });
  }

  update(id: string, input: UpdateFormulaBody): Promise<QuotationFormula> {
    return this.api.request<QuotationFormula>({
      path: `quotation-formulas/${encodeURIComponent(id)}`,
      method: 'PATCH',
      json: input,
    });
  }

  preview(id: string): Promise<{ readonly id: string; readonly preview: string }> {
    return this.api.request<{ readonly id: string; readonly preview: string }>({
      path: `quotation-formulas/${encodeURIComponent(id)}/preview`,
    });
  }
}
