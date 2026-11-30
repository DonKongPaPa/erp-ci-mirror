/**
 * R-096 第五片复核修复：没有类型的往来单位引用按「原因」判侧。
 *
 * 这份映射前后端共用：服务端的 `partner-refs` 用它解析列表名称与筛选，
 * 出入库表单用它决定选择器读哪一侧的选项、详情读哪一侧的档案。
 * 不按单据方向判断 —— 采购退货 / 其他出库是出库但对方是供应商，
 * 销售退货是入库但对方是客户，生产入库 / 内部领用没有对方侧。
 */
export type PartnerSide = 'customers' | 'suppliers';

export const PARTNER_ARCHIVE_TABLE: Readonly<Record<PartnerSide, PartnerSide>> = {
  customers: 'customers',
  suppliers: 'suppliers',
};

const SUPPLIER_REASONS: readonly string[] = [
  'purchase_receipt', 'purchase_return', 'other_in', 'other_out',
];
const CUSTOMER_REASONS: readonly string[] = ['sales_issue', 'sales_return'];

/** 某一侧的 reason 集合：供列表筛选的 whereIn 使用，与 partnerSideOfReason 同源。 */
export function partnerReasonsOfSide(side: PartnerSide): readonly string[] {
  return side === 'suppliers' ? SUPPLIER_REASONS : CUSTOMER_REASONS;
}

export function partnerSideOfReason(reason: string | null | undefined): PartnerSide | null {
  if (reason === null || reason === undefined) return null;
  if (SUPPLIER_REASONS.includes(reason)) return 'suppliers';
  if (CUSTOMER_REASONS.includes(reason)) return 'customers';
  return null;
}
