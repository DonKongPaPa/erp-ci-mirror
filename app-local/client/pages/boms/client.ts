import type { ApiClient } from '@nocobase/app-client';

import type { EntityPage } from '#components/erp/list-state';
import type { BomUnitCost } from '#lib/unit-cost';

/**
 * R-019 波 2 BOM 端点的客户端。端点直接回对象或一页，没有 `{ data }` 外层。
 * 金额列由服务端按 `items.viewPurchasePrice` 裁掉：没有键就没有列，页面不画空列。
 */

export type BomStatus = 'active' | 'inactive';

export interface BomItemSummary {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unitCode: string;
}

export interface BomLineItem extends BomItemSummary {
  readonly brand: string | null;
  readonly manufacturerModel: string | null;
  /** RS-ITM-020：只在持有 items.viewPurchasePrice 时出现；没有该动作时键不存在。 */
  readonly basePurchasePrice?: number | null;
}

export interface BomLine {
  readonly id: string;
  readonly lineNo: number;
  readonly itemId: string;
  readonly qty: number;
  readonly lossRate: number;
  readonly childBomId: string | null;
  readonly note: string | null;
  readonly item: BomLineItem;
}

export interface BomFile {
  readonly id: string;
  readonly name: string;
  readonly contentType: string;
  readonly size: number;
}

export interface BomOperation {
  readonly id: string;
  readonly stepNo: number;
  readonly operationId: string | null;
  readonly operationCode: string;
  readonly name: string;
  readonly unitWorkload: number | null;
  readonly workCenterId: string | null;
  readonly workCenter: { readonly id: string; readonly code: string; readonly name: string } | null;
  readonly owner: { readonly userId: string; readonly name: string } | null;
  readonly unitPrice: number | null;
  readonly note: string | null;
  readonly sourceKey: string | null;
  readonly files: readonly BomFile[];
}

export interface Bom {
  readonly id: string;
  readonly docNo: string;
  readonly version: string;
  readonly product: BomItemSummary;
  readonly isDefault: boolean;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly dailyOutput: number | null;
  readonly status: BomStatus;
  readonly groupCode: string | null;
  readonly remark: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lines: readonly BomLine[];
  readonly operations: readonly BomOperation[];
  readonly files: readonly BomFile[];
  /** R-133：详情成本块；列表不带。 */
  readonly unitCost?: BomUnitCost;
}

/** 列表行不带配件行、工序区与附件。 */
export type BomSummary = Omit<Bom, 'lines' | 'operations' | 'files'>;

export interface BomListQuery {
  readonly productId?: string;
  readonly status?: BomStatus;
  readonly page: number;
  readonly pageSize: number;
}

export interface BomLineInput {
  readonly itemId: string;
  readonly qty: number;
  readonly lossRate?: number;
  readonly childBomId?: string;
  readonly note?: string | null;
}

export interface BomOperationInput {
  readonly stepNo: number;
  readonly operationId?: string | null;
  readonly operationCode: string;
  readonly name: string;
  readonly unitWorkload?: number | null;
  readonly workCenterId?: string | null;
  readonly ownerUserId?: string | null;
  readonly unitPrice?: number | null;
  readonly note?: string | null;
  readonly sourceKey?: string | null;
  readonly fileIds?: readonly string[];
}

export interface CreateBomInput {
  readonly version: string;
  readonly productId: string;
  readonly isDefault?: boolean;
  readonly effectiveFrom: string;
  readonly effectiveTo?: string | null;
  readonly dailyOutput?: number | null;
  readonly groupCode?: string | null;
  readonly remark?: string;
  readonly fileIds?: readonly string[];
  readonly lines: readonly BomLineInput[];
  readonly operations?: readonly BomOperationInput[];
}

export interface UpdateBomInput {
  readonly version?: string;
  readonly isDefault?: boolean;
  readonly effectiveFrom?: string;
  readonly effectiveTo?: string | null;
  readonly dailyOutput?: number | null;
  readonly status?: BomStatus;
  readonly groupCode?: string | null;
  readonly remark?: string;
  readonly fileIds?: readonly string[];
  readonly lines?: readonly BomLineInput[];
  readonly operations?: readonly BomOperationInput[];
}

/** R019-05：源版本此后一直生效时，复制请求必须显式给一段不重叠的生效区间。 */
export interface BomCopyInput {
  readonly effectiveFrom?: string;
  readonly effectiveTo?: string | null;
}

/** RS-ITM-022：旧系统一阶到四阶，外加全部；后端本来就接受 1–32 与 all。 */
export type BomExplodeLevel = '1' | '2' | '3' | '4' | 'all';

export interface ExplodeNode {
  readonly nodeId: string;
  readonly parentNodeId: string | null;
  readonly bomId: string;
  readonly docNo: string;
  readonly version: string;
  readonly itemId: string;
  readonly item: BomItemSummary;
  readonly qtyPerUnit: number;
  readonly lossRate: number;
  readonly effectiveQty: number;
  readonly depth: number;
}

/** 有价格动作时 totals 行才多出两个键；没有时这两个键不出现。 */
export interface ExplodeTotal {
  readonly itemId: string;
  readonly code: string;
  readonly name: string;
  readonly unitCode: string;
  readonly qty: number;
  readonly basePurchasePrice?: number | null;
  readonly estimatedCost?: number | null;
}

export interface ExplodeResult {
  readonly productId: string;
  readonly asOf: string;
  readonly levels: number;
  readonly root: {
    readonly bomId: string;
    readonly docNo: string;
    readonly version: string;
    readonly productId: string;
    readonly isDefault: boolean;
    readonly effectiveFrom: string;
    readonly effectiveTo: string | null;
  };
  readonly nodes: readonly ExplodeNode[];
  readonly totals: readonly ExplodeTotal[];
  readonly cycles: readonly string[][];
}

function searchOf(query: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  return search.toString();
}

export class BomsClient {
  constructor(private readonly api: ApiClient) {}

  list(query: BomListQuery): Promise<EntityPage<BomSummary>> {
    return this.api.request<EntityPage<BomSummary>>({
      path: `boms?${searchOf(query)}`,
    });
  }

  detail(id: string): Promise<Bom> {
    return this.api.request<Bom>({ path: `boms/${encodeURIComponent(id)}` });
  }

  create(input: CreateBomInput): Promise<Bom> {
    return this.api.request<Bom>({
      path: 'boms',
      method: 'POST',
      json: input,
    });
  }

  update(id: string, input: UpdateBomInput): Promise<Bom> {
    return this.api.request<Bom>({
      path: `boms/${encodeURIComponent(id)}`,
      method: 'PATCH',
      json: input,
    });
  }

  void(id: string, reason: string): Promise<Bom> {
    return this.api.request<Bom>({
      path: `boms/${encodeURIComponent(id)}/void`,
      method: 'POST',
      json: { reason },
    });
  }

  /** RS-ITM-023：复制生成新版本；新单号与新版本名由服务端发，页面只带源单 id。 */
  copy(id: string, input?: BomCopyInput): Promise<Bom> {
    return this.api.request<Bom>({
      path: `boms/${encodeURIComponent(id)}/copy`,
      method: 'POST',
      json: input ?? {},
    });
  }

  explode(
    productId: string,
    asOf: string,
    levels: BomExplodeLevel,
  ): Promise<ExplodeResult> {
    const query = searchOf({ productId, asOf, levels });
    return this.api.request<ExplodeResult>({ path: `boms/explode?${query}` });
  }
}
