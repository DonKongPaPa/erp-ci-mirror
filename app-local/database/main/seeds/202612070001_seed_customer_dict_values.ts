import { randomUUID } from 'node:crypto';

import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * P0：客户联系人表单里两类有据的字典值。
 *
 * - `trade_type`：内贸 / 外贸 —— RS-CUS-010 的验收口径明确要求这两个可选；
 * - `follow_up_status`：成交 —— 旧系统截图见到的现值。
 *
 * 名称来自证据；`code` 是新系统自己的稳定标识，取可读的英文缩写（不是旧系统给的）。
 * 来源 / 级别 / 规模 / 标签 / 交付地址没有证据，本种子不编造，留空由用户维护。
 *
 * 幂等：按 `(dictType, code)` 与 `(dictType, name)` 双键判重，已有的一个字不改，
 * 重跑不写；已停用的不补回 active，用户改过的名字不被覆盖。
 */
export const CUSTOMER_DICT_VALUE_SEED = [
  { dictType: 'trade_type', code: 'DOMESTIC_TRADE', name: '内贸' },
  { dictType: 'trade_type', code: 'FOREIGN_TRADE', name: '外贸' },
  { dictType: 'follow_up_status', code: 'DEAL_CLOSED', name: '成交' },
] as const;

export interface CustomerDictValueSeedReport {
  readonly inserted: readonly string[];
  readonly skipped: readonly string[];
}

const keyOf = (entry: { readonly dictType: string; readonly code: string }): string =>
  `${entry.dictType}:${entry.code}`;

export async function persistCustomerDictValues(
  query: QueryAdapter,
): Promise<CustomerDictValueSeedReport> {
  const dictTypes = [...new Set(CUSTOMER_DICT_VALUE_SEED.map((entry) => entry.dictType))];
  const existing = (await query.selectFrom('bizDictEntries')
    .select(['dictType', 'code', 'name', 'sort'])
    .where('dictType', 'in', dictTypes)
    .execute()) as unknown as readonly {
    readonly dictType: string;
    readonly code: string;
    readonly name: string;
    readonly sort: number;
  }[];
  const codes = new Set(existing.map((row) => `${row.dictType}:${row.code}`));
  const names = new Set(existing.map((row) => `${row.dictType}:${row.name}`));
  const nextSort = new Map<string, number>();
  for (const row of existing) {
    nextSort.set(row.dictType, Math.max(nextSort.get(row.dictType) ?? 0, row.sort));
  }
  const inserted: string[] = [];
  const skipped: string[] = [];
  const now = new Date();
  for (const entry of CUSTOMER_DICT_VALUE_SEED) {
    const key = keyOf(entry);
    if (codes.has(key) || names.has(`${entry.dictType}:${entry.name}`)) {
      skipped.push(key);
      continue;
    }
    const sort = (nextSort.get(entry.dictType) ?? 0) + 1;
    nextSort.set(entry.dictType, sort);
    await query.insertInto('bizDictEntries').values({
      id: randomUUID(),
      dictType: entry.dictType,
      code: entry.code,
      name: entry.name,
      rate: null,
      startDate: null,
      endDate: null,
      description: null,
      isDefault: false,
      sort,
      status: 'active',
      createdById: 'seed-customer-dict-values',
      createdAt: now,
      updatedAt: now,
    }).execute();
    codes.add(key);
    names.add(`${entry.dictType}:${entry.name}`);
    inserted.push(key);
  }
  return { inserted, skipped };
}

export default defineSeed({
  name: '202612070001_seed_customer_dict_values',
  async run({ query }) {
    await persistCustomerDictValues(query);
  },
});
