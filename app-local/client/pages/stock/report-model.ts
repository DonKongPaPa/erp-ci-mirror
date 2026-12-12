/** RS-INV-029 / 030 两条只读查询页共用的行形状。 */
export interface BatchRow {
  readonly itemId: string;
  readonly warehouseId: string;
  readonly batchNo: string;
  readonly qty: number;
}

export type AgingTier = '30' | '60' | '90' | '180';

export const AGING_TIERS: readonly AgingTier[] = ['30', '60', '90', '180'];

export interface SlowMovingRow extends BatchRow {
  /** 从未出库是 null，不编造日期。 */
  readonly lastOutboundAt: string | null;
  /** 从未出库是 null，界面显示「从未出库」。 */
  readonly idleDays: number | null;
  readonly agingTier: AgingTier | null;
}
