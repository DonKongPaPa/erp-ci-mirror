import type { Order } from '../orders/client.js';
import type { LineDraft } from './model.js';

/**
 * R-020 从订单发起退货的行映射，与组件分开成纯模块（fast refresh）：
 * 来源选择与详情页「退货」按钮的 URL 预填共用这一份。
 */

/** 页面自己发的行键（不是明细 id）：来源选择与预填共用。 */
export function pickedKey(): string {
  return `picked-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * 从订单发起退货时带出的行：只取已收 / 已发数量 > 0 的行，
 * 数量快照记的是已收 / 已发数，退货数量留空由用户填。
 */
export function linesFromOrder(order: Order): readonly LineDraft[] {
  return order.lines
    .filter((line) => line.doneQty > 0)
    .map((line) => ({
      key: pickedKey(),
      sourceLineId: line.id,
      itemId: line.itemId,
      itemLabel: line.itemId,
      unitCode: '',
      warehouseId: order.warehouseId ?? '',
      batchNo: '',
      qty: line.doneQty,
      remainQty: line.doneQty,
      returnQty: '',
      note: '',
    }));
}
