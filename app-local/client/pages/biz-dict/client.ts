import type { ApiClient } from '@nocobase/app-client';
import type { EntityPage } from '#components/erp/list-state';

/** R-072 字典类型白名单（含复刻补齐的类型）；标签由 `/biz-dict/types` 给，这里只校验地址栏里的类型。 */
export const DICT_TYPES = [
  'project',
  'settlement',
  'supplier_group',
  'customer_group',
  'income_type',
  'expense_type',
  'invoice_type',
  'tax_rate',
  'fund_account',
  'bom_group',
  'customer_source',
  'company_scale',
  'customer_tag',
  'social_media_type',
  'decision_role',
  'contact_method',
  'drawing_type',
  'document_type',
  'payment_method',
  'purchase_payer',
  'sales_party',
  'reimbursement_type',
  'trade_type',
  'customer_level',
  'follow_up_status',
  'delivery_address',
  // R-070 第三批复刻：质检项与质检清单与服务端白名单对齐（此前漏了，
  // ?type=quality_item 的新建回落「不认识的字典类型」、直达编辑永远取不到数）。
  'quality_item',
  'quality_checklist',
  // RS-SET-017（R-072 复刻补齐第三批）：订单选项五类；只校验地址栏里的类型，
  // 「销售流程」占位页签不是字典，不进这份清单。
  'seal_type',
  'quotation_method',
  'logistics_company',
  'delivery_method',
  'trade_terms',
] as const;

export type EntryStatus = 'active' | 'inactive';

/**
 * RS-SET-007：与服务端 `LOCKED_DICT_TYPES` 同一口径。社媒类型是系统默认清单，
 * 条目不可改名、不可停用、不可删；列表不出编辑与停用入口，直达编辑地址也只读。
 */
export const LOCKED_DICT_TYPES = ['social_media_type'] as const;

export const isLockedDictType = (dictType: string): boolean =>
  (LOCKED_DICT_TYPES as readonly string[]).includes(dictType);


/** 一条字典取值，与 R-072 的 `Entry` 逐列对应；建单人标识服务端不回。 */
export interface Entry {
  readonly id: string;
  readonly dictType: string;
  readonly code: string;
  readonly name: string;
  readonly rate: number | null;
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly description: string | null;
  readonly isDefault: boolean;
  readonly sort: number;
  readonly status: EntryStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DictTypeItem {
  readonly dictType: string;
  readonly label: string;
}

export interface EntryListQuery {
  /** 不传就是所有分组混列。 */
  readonly dictType?: string;
  /** `all` 只是列表筛选用，不是一条取值的状态。 */
  readonly status?: EntryStatus | 'all';
  readonly q?: string;
  readonly page?: number;
  readonly pageSize?: number;
}

/** 码与类型建成后不可改，`id` 与时间戳由服务端写。额外列只给适用的类型。 */
export interface CreateEntryBody {
  readonly dictType: string;
  readonly code: string;
  readonly name: string;
  readonly rate?: number;
  readonly startDate?: string;
  readonly endDate?: string;
  readonly description?: string;
  readonly isDefault?: boolean;
  readonly sort?: number;
}

export interface UpdateEntryBody {
  readonly name?: string;
  readonly rate?: number | null;
  readonly startDate?: string | null;
  readonly endDate?: string | null;
  readonly description?: string | null;
  readonly isDefault?: boolean;
  readonly sort?: number;
  readonly status?: EntryStatus;
}

function searchOf(query: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  return search.toString();
}

/** R-072 的五个字典端点：类型、列表、建、改、整组排序。没有删除，停任用 PATCH status。 */
export class BizDictClient {
  constructor(private readonly api: ApiClient) {}

  types(): Promise<{ items: readonly DictTypeItem[] }> {
    return this.api.request<{ items: readonly DictTypeItem[] }>({
      path: 'biz-dict/types',
    });
  }

  list(query: EntryListQuery): Promise<EntityPage<Entry>> {
    return this.api.request<EntityPage<Entry>>({
      path: `biz-dict/entries?${searchOf(query)}`,
    });
  }

  create(input: CreateEntryBody): Promise<Entry> {
    return this.api.request<Entry>({
      path: 'biz-dict/entries',
      method: 'POST',
      json: input,
    });
  }

  update(id: string, input: UpdateEntryBody): Promise<Entry> {
    return this.api.request<Entry>({
      path: `biz-dict/entries/${encodeURIComponent(id)}`,
      method: 'PATCH',
      json: input,
    });
  }

  /** 按给定顺序重写 sort；只用在用的行，请求体不夹带别的键。 */
  reorder(
    dictType: string,
    ids: readonly string[],
  ): Promise<{ items: readonly Entry[] }> {
    return this.api.request<{ items: readonly Entry[] }>({
      path: 'biz-dict/entries/reorder',
      method: 'POST',
      json: { dictType, ids: [...ids] },
    });
  }
}
