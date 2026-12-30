/**
 * R-133：单件估算成本在客户端各页共用的形状与提示码映射。
 * 服务端按 BOM 现算，页面只显示它给的数与提示码；金额与是否低于成本在页面按同一口径判断。
 */
export type UnitCostMessage =
  | 'no-effective-bom'
  | 'missing-purchase-price'
  | 'missing-operation-price'
  | 'bom-unavailable';

export interface UnitCost {
  readonly materialCost: number | null;
  readonly operationCost: number | null;
  readonly totalCost: number | null;
  readonly complete: boolean;
  readonly bomDocNo: string | null;
  readonly messages: readonly UnitCostMessage[];
}

/** BOM 详情的成本块：没有 items.viewPurchasePrice 时 materialCost / totalCost 两个键不出现。 */
export interface BomUnitCost {
  readonly materialCost?: number | null;
  readonly operationCost?: number | null;
  readonly totalCost?: number | null;
  readonly complete: boolean;
  readonly bomDocNo?: string | null;
  readonly messages: readonly UnitCostMessage[];
}

export const UNIT_COST_MESSAGE_KEYS: Readonly<Record<UnitCostMessage, string>> = {
  'no-effective-bom': 'noEffectiveBom',
  'missing-purchase-price': 'missingPurchasePrice',
  'missing-operation-price': 'missingOperationPrice',
  'bom-unavailable': 'bomUnavailable',
};
