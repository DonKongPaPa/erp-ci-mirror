import type { Application } from '@nocobase/app-server/application';
import {
  databaseManagerToken,
  type DatabaseManager,
} from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';

import {
  bomExploderToken,
  MAX_DEPTH,
  type BomExploder,
  type ExplodeResult,
} from './bom-explode.js';
import { BomRuleError, round4 } from './boms.js';

/**
 * R-133 第一片：报价单、现查端点与 BOM 详情共用的单件估算成本。
 *
 * 口径：材料 = Σ（展开数量（含损耗）× 基准采购价），多级递归复用 BOM 展开的唯一实现；
 * 工序 = Σ（BOM 工序的加工单价，按每件成品计）；不算外协、税、加成。
 * 缺采购价 / 缺加工单价只把填了的加起来，标记不完整并给出提示码。
 */
export type UnitCostMessage =
  | 'no-effective-bom'
  | 'missing-purchase-price'
  | 'missing-operation-price'
  | 'bom-unavailable';

export interface UnitCostView {
  readonly materialCost: number | null;
  readonly operationCost: number | null;
  readonly totalCost: number | null;
  readonly complete: boolean;
  readonly bomDocNo: string | null;
  readonly messages: readonly UnitCostMessage[];
}

export interface UnitCostEstimator {
  /** 按物料估：非成品 / 找不到物料返回 null；成品没有生效 BOM 返回带提示的空成本。 */
  estimateItem(itemId: string, asOf: string): Promise<UnitCostView | null>;
  /** 按 BOM 版本估：BOM 详情的成本块看当前这一版，子 BOM 仍按 asOf 选版。 */
  estimateBom(bomId: string, asOf: string): Promise<UnitCostView>;
}

interface CostItemRow {
  readonly id: string;
  readonly itemType: string;
}

interface CostOperationRow {
  readonly bomId: string;
  readonly unitPrice: number | string | null;
}

function emptyCost(messages: readonly UnitCostMessage[]): UnitCostView {
  return {
    materialCost: null,
    operationCost: null,
    totalCost: null,
    complete: false,
    bomDocNo: null,
    messages,
  };
}

export class DatabaseUnitCostEstimator implements UnitCostEstimator {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly exploder: BomExploder,
  ) {}

  public async estimateItem(itemId: string, asOf: string): Promise<UnitCostView | null> {
    const item = await this.database
      .repository<CostItemRow>('items')
      .findOne({ filter: { id: itemId } });
    if (item === undefined || item.itemType !== 'product') return null;
    try {
      const result = await this.exploder.explode(itemId, asOf, MAX_DEPTH, true);
      return await this.fromResult(result);
    } catch (error) {
      return this.fromError(error);
    }
  }

  public async estimateBom(bomId: string, asOf: string): Promise<UnitCostView> {
    try {
      const result = await this.exploder.explodeBom(bomId, asOf, MAX_DEPTH, true);
      return await this.fromResult(result);
    } catch (error) {
      return this.fromError(error);
    }
  }

  private async fromResult(result: ExplodeResult): Promise<UnitCostView> {
    let material = 0;
    let missingPurchasePrice = false;
    for (const total of result.totals) {
      if (
        total.basePurchasePrice === null ||
        total.basePurchasePrice === undefined ||
        total.estimatedCost === null ||
        total.estimatedCost === undefined
      ) {
        missingPurchasePrice = true;
        continue;
      }
      material += total.estimatedCost;
    }

    const operations = await this.database
      .repository<CostOperationRow>('bomOperations')
      .findMany({ filter: { bomId: result.root.bomId } });
    let operation = 0;
    let missingOperationPrice = false;
    for (const row of operations) {
      if (row.unitPrice === null || row.unitPrice === undefined) {
        missingOperationPrice = true;
        continue;
      }
      const price = Number(row.unitPrice);
      if (!Number.isFinite(price)) {
        missingOperationPrice = true;
        continue;
      }
      operation += price;
    }

    const messages: UnitCostMessage[] = [
      ...(missingPurchasePrice ? ['missing-purchase-price' as const] : []),
      ...(missingOperationPrice ? ['missing-operation-price' as const] : []),
    ];
    const materialCost = round4(material);
    const operationCost = round4(operation);
    return {
      materialCost,
      operationCost,
      totalCost: round4(materialCost + operationCost),
      complete: messages.length === 0,
      bomDocNo: result.root.docNo,
      messages,
    };
  }

  private fromError(error: unknown): UnitCostView {
    if (!(error instanceof BomRuleError)) throw error;
    return emptyCost([
      error.code === 'not-effective' ? 'no-effective-bom' : 'bom-unavailable',
    ]);
  }
}

export const unitCostEstimatorToken: ServiceToken<UnitCostEstimator> =
  createServiceToken<UnitCostEstimator>('app/unit-cost-estimator');

export default class UnitCostProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.unit-cost';

  public override register(): void {
    this.app.container.singleton(unitCostEstimatorToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      const exploder = this.app.container.resolve(bomExploderToken);
      return new DatabaseUnitCostEstimator(database, exploder);
    });
  }
}
