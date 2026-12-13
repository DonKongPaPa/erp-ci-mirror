import type { ApiClient } from '@nocobase/app-client';
import type { EntityPage } from '#components/erp/list-state';

export type ItemStatus = 'active' | 'inactive';
// RS-ITM-025：服务类物品只能进销售 / 采购 / 报价行，不能进 BOM 与出入库行。
export type ItemType = 'material' | 'product' | 'service';

/** 一条物料，与 R-019 的 `Item` 对应。响应里另有建单人的账号 id，页面不读它，也不展开成人员信息。 */
export interface Item {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly itemType: ItemType;
  readonly categoryCode: string | null;
  readonly unitCode: string;
  readonly status: ItemStatus;
  /** R019-06：隐藏 = 列表与选择器里默认不出现；与停用（status）互相独立。 */
  readonly hidden: boolean;
  readonly legacyCode: string | null;
  readonly englishName: string | null;
  readonly stockMin: number | null;
  readonly stockMax: number | null;
  /** 没有对应价格动作时服务端不回这两个键：是 undefined，不是 null，页面不拿空值占成 0。 */
  readonly basePurchasePrice?: number | null;
  readonly baseSalesPrice?: number | null;
  readonly barcode: string | null;
  readonly brand: string | null;
  readonly manufacturerModel: string | null;
  readonly auxUnitCode: string | null;
  readonly unitRatio: number | null;
  readonly purchaseLeadDays: number | null;
  /** 复刻补齐 第 1 条：无 inventory:stockView 时服务端不回这两个键。 */
  readonly currentStock?: number;
  readonly stockStatus?: 'belowMin' | 'aboveMax' | 'normal' | 'negative';
  readonly note: string | null;
  // RS-ITM-011：详情端点额外拼出 images / files；列表不带这两个键。
  readonly description?: string | null;
  readonly imageFileIds?: readonly string[] | null;
  readonly images?: readonly ItemFile[];
  readonly files?: readonly ItemFile[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ItemFile {
  readonly id: string;
  readonly name: string;
  readonly contentType: string;
  readonly size: number;
}

export interface Unit {
  readonly code: string;
  readonly name: string;
  /** 0–10。 */
  readonly decimals: number;
  readonly status: ItemStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface Category {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly sort: number;
  readonly status: ItemStatus;
  /** 从根到它自己；明细的类目列用它拼「一级 / 二级 / 三级」。 */
  readonly path?: readonly { readonly code: string; readonly name: string }[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** 编码、状态、建单人与时间戳由服务端写，不在里面。空串会被清成 `null`。 */
export interface CreateItemInput {
  readonly name: string;
  readonly itemType: ItemType;
  readonly unitCode: string;
  readonly spec?: string | null;
  readonly categoryCode?: string | null;
  readonly legacyCode?: string | null;
  readonly englishName?: string | null;
  readonly stockMin?: number;
  readonly stockMax?: number;
  readonly basePurchasePrice?: number;
  readonly baseSalesPrice?: number;
  readonly barcode?: string | null;
  readonly brand?: string | null;
  readonly manufacturerModel?: string | null;
  readonly auxUnitCode?: string | null;
  readonly unitRatio?: number;
  readonly purchaseLeadDays?: number;
  readonly note?: string | null;
  readonly description?: string | null;
  readonly imageFileIds?: readonly string[];
  readonly fileIds?: readonly string[];
}

/** 编码不在里面：带了服务端会拒（`ITEM_CODE_IMMUTABLE`）。`categoryCode: null` 表示清空。 */
export interface UpdateItemInput {
  readonly name?: string;
  readonly spec?: string | null;
  readonly itemType?: ItemType;
  readonly categoryCode?: string | null;
  readonly unitCode?: string;
  readonly status?: ItemStatus;
  /** R019-06：隐藏开关，与停用同一个 PATCH。 */
  readonly hidden?: boolean;
  readonly legacyCode?: string | null;
  readonly englishName?: string | null;
  readonly stockMin?: number | null;
  readonly stockMax?: number | null;
  readonly basePurchasePrice?: number | null;
  readonly baseSalesPrice?: number | null;
  readonly barcode?: string | null;
  readonly brand?: string | null;
  readonly manufacturerModel?: string | null;
  readonly auxUnitCode?: string | null;
  readonly unitRatio?: number | null;
  readonly purchaseLeadDays?: number | null;
  readonly note?: string | null;
  readonly description?: string | null;
  readonly imageFileIds?: readonly string[] | null;
  readonly fileIds?: readonly string[] | null;
}

export interface CreateUnitInput {
  readonly code: string;
  readonly name: string;
  readonly decimals?: number;
}

/** 编码不能改；停用与启用也是它：`{ status }`。 */
export interface UpdateUnitInput {
  readonly name?: string;
  readonly decimals?: number;
  readonly status?: ItemStatus;
}

/** `id` 由前端生成 UUID；`parentId: null` 表示根分类。 */
export interface CreateCategoryInput {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly parentId?: string | null;
  readonly sort?: number;
}

/** 编码不能改；`parentId: null` 表示移到根。 */
export interface UpdateCategoryInput {
  readonly name?: string;
  readonly parentId?: string | null;
  readonly sort?: number;
  readonly status?: ItemStatus;
}

export interface ItemListQuery {
  readonly q?: string;
  readonly status?: ItemStatus;
  readonly itemType?: ItemType;
  readonly categoryCode?: string;
  readonly stockStatus?: 'belowMin' | 'aboveMax' | 'normal' | 'negative';
  readonly displayStatus?: 'active' | 'inactive';
  /** R019-06：不传等价于 `false`（只看未隐藏）；地址栏里只在选了后两个值时出现。 */
  readonly hidden?: 'false' | 'true' | 'all';
  readonly page?: number;
  readonly pageSize?: number;
}

export interface DictionaryListQuery {
  readonly q?: string;
  readonly status?: ItemStatus;
  readonly page?: number;
  readonly pageSize?: number;
}

function searchOf(query: DictionaryListQuery): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  return search.toString();
}

/** 复刻补齐 第 2 条：物品详情的四段往来摘要；没授权的段服务端回空数组。 */
export interface ItemRelationOrder {
  readonly orderNo: string;
  readonly orderDate: string;
  readonly qty: number;
  readonly amount: number | null;
}

export interface ItemStockTransaction {
  readonly docNo: string;
  readonly at: string;
  readonly qtyDelta: number;
  readonly balanceAfter: number;
}

export interface ItemBomRelation {
  readonly docNo: string;
  readonly version: string;
  readonly isDefault: boolean;
  readonly dailyOutput: number | null;
}

export interface ItemRelations {
  readonly purchases: readonly ItemRelationOrder[];
  readonly sales: readonly ItemRelationOrder[];
  readonly stockTransactions: readonly ItemStockTransaction[];
  readonly boms: readonly ItemBomRelation[];
}

/** R-019 的十二个端点。端点直接回一条记录或一页，没有 `{ data }` 外层；没有删除，停用代替。 */
export class ItemsClient {
  constructor(private readonly api: ApiClient) {}

  listItems(query: ItemListQuery): Promise<EntityPage<Item>> {
    return this.api.request<EntityPage<Item>>({
      path: `items?${searchOf(query)}`,
    });
  }

  get(id: string): Promise<Item> {
    return this.api.request<Item>({
      path: `items/${encodeURIComponent(id)}`,
    });
  }

  relations(id: string): Promise<ItemRelations> {
    return this.api.request<ItemRelations>({
      path: `items/${encodeURIComponent(id)}/relations`,
    });
  }

  create(input: CreateItemInput): Promise<Item> {
    return this.api.request<Item>({
      path: 'items',
      method: 'POST',
      json: input,
    });
  }

  /** 改名称、规格、分类、单位、备注；停用与启用也是它：`{ status }`。 */
  update(id: string, input: UpdateItemInput): Promise<Item> {
    return this.api.request<Item>({
      path: `items/${encodeURIComponent(id)}`,
      method: 'PATCH',
      json: input,
    });
  }

  /** RS-ITM-006：服务端重发编码；请求体不读客户端给的 code。 */
  copy(id: string): Promise<Item> {
    return this.api.request<Item>({
      path: `items/${encodeURIComponent(id)}/copy`,
      method: 'POST',
      json: {},
    });
  }

  /** RS-ITM-004：导出全部物品为 UTF-8 CSV，列名与导入工具一致。 */
  exportItems(): Promise<string> {
    return this.api.request<string>({ path: 'items/export' });
  }

  listUnits(query: DictionaryListQuery): Promise<EntityPage<Unit>> {
    return this.api.request<EntityPage<Unit>>({
      path: `units?${searchOf(query)}`,
    });
  }

  getUnit(code: string): Promise<Unit> {
    return this.api.request<Unit>({
      path: `units/${encodeURIComponent(code)}`,
    });
  }

  createUnit(input: CreateUnitInput): Promise<Unit> {
    return this.api.request<Unit>({
      path: 'units',
      method: 'POST',
      json: input,
    });
  }

  updateUnit(code: string, input: UpdateUnitInput): Promise<Unit> {
    return this.api.request<Unit>({
      path: `units/${encodeURIComponent(code)}`,
      method: 'PATCH',
      json: input,
    });
  }

  listCategories(query: DictionaryListQuery): Promise<EntityPage<Category>> {
    return this.api.request<EntityPage<Category>>({
      path: `item-categories?${searchOf(query)}`,
    });
  }

  getCategory(id: string): Promise<Category> {
    return this.api.request<Category>({
      path: `item-categories/${encodeURIComponent(id)}`,
    });
  }

  createCategory(input: CreateCategoryInput): Promise<Category> {
    return this.api.request<Category>({
      path: 'item-categories',
      method: 'POST',
      json: input,
    });
  }

  updateCategory(id: string, input: UpdateCategoryInput): Promise<Category> {
    return this.api.request<Category>({
      path: `item-categories/${encodeURIComponent(id)}`,
      method: 'PATCH',
      json: input,
    });
  }
}
