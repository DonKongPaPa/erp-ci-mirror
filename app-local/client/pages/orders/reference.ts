import type { ItemType } from '../items/client.js';

export { useOptionPage as useReferencePage } from '#components/erp/options';

/**
 * 订单页面要用的三份档案：物料（R-019）、往来单位（R-014）、仓库（R-020）。
 * 订单的明细行只有 `itemId`，表头自带往来单位摘要；选物料、选仓库、对物料的名字都要另取列表。
 */

/** 一条物料，与 R-019 的 `Item` 对应；建单人标识不取。 */
export interface Item {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  // RS-ITM-015：预填时把按 id 查到的物品并进下拉，它可能是服务类，沿用档案端的枚举。
  readonly itemType: ItemType;
  readonly categoryCode: string | null;
  readonly barcode?: string | null;
  /** RS-SAL-005：明细五列从物品主档联读；老接口形状里没有这三个键时按空值画「—」。 */
  readonly englishName?: string | null;
  readonly brand?: string | null;
  readonly manufacturerModel?: string | null;
  /** RS-SAL-005：明细图片列只读首图；没有图片、或老接口形状里没有这个键时格子为空。 */
  readonly itemImageFileId?: string | null;
  readonly unitCode: string;
  /** RS-SAL-005：基本单位数量按物品的辅助单位换算系数算；没有系数时按 1。 */
  readonly auxUnitCode?: string | null;
  readonly unitRatio?: number | null;
  readonly status: 'active' | 'inactive';
}

/** 往来单位列表行里页面用得到的三列。 */
export interface PartnerOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status?: 'active' | 'inactive';
}

export interface WarehouseOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status: 'active' | 'inactive';
}

/** 下拉选择的一个选项。 */
export interface Choice {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
}

/** 选物料用的选项：「编码 名称」；停用的物料列出来但选不了（编辑时已有的行要显示名字）。 */
export function itemChoices(
  items: readonly Item[],
  inactiveLabel: string,
): Choice[] {
  return items.map((item) => ({
    value: item.id,
    label:
      `${item.code} ${item.name}` +
      (item.status === 'active' ? '' : ` (${inactiveLabel})`),
    disabled: item.status !== 'active',
  }));
}

/** 通用分页读取器现在放在地基里，订单与出入库、财务页共用一份（见 `components/erp/options.ts`）。 */
