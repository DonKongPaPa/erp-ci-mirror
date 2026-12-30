import type { SourceLineOption } from './client.js';
import type { LineDraft } from './model.js';

/**
 * R-020 来源行 → 表单明细：出入库单来源与订单来源共用同一形状（服务端算好
 * 来源数量、尚可退、已收/已发与已退），数量口径与建单校验同一个数。
 */

/** 页面自己发的行键（不是明细 id）：来源选择与预填共用。 */
export function pickedKey(): string {
  return `picked-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function linesFromSourceOption(option: {
  readonly lines: readonly SourceLineOption[];
}): readonly LineDraft[] {
  return option.lines
    .filter((line) => line.qty > 0)
    .map((line) => {
      const label = `${line.itemCode} ${line.itemName}`.trim();
      return {
        key: pickedKey(),
        sourceLineId: line.sourceLineId,
        itemId: line.itemId,
        itemLabel: label === '' ? '—' : label,
        unitCode: line.unitCode,
        warehouseId: line.warehouseId,
        batchNo: line.batchNo,
        qty: line.qty,
        remainQty: line.remainQty,
        doneQty: line.doneQty,
        returnedQty: line.returnedQty,
        returnQty: '',
        note: '',
      };
    });
}
