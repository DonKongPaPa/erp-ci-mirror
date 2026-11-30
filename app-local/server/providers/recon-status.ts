/**
 * R-065 对账单的核销状态：两个核销列各自与本期金额比，两列都到了才 settled；
 * 只有一列有进展、或一列到了另一列没到，都是 partial；两列都是 0 是 unsettled。
 * 金额是两位小数，比较留 0.005 容差，避免浮点误差把差一点的数判成没到。
 * 宁可少报，不可多报「已核销」。
 *
 * 单独放在这里是因为订单回写要重算对账单状态，而回写模块不能反向依赖 reconciliation。
 */
export type ReconStatus = 'unsettled' | 'partial' | 'settled';

export function stateOfRecon(
  periodAmount: number,
  first: number,
  second: number,
): ReconStatus {
  if (first === 0 && second === 0) return 'unsettled';
  const tolerance = 0.005;
  if (first + tolerance >= periodAmount && second + tolerance >= periodAmount) return 'settled';
  return 'partial';
}
