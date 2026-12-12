import { randomUUID } from 'node:crypto';

import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * RS-FIN-006：支出类型的 11 个固定名称（R-065.md:739）。
 *
 * 功能清单 :509 另有两个「按具体款项随手起的一次性名称（略）」——没有原文，
 * 不编造占位，留给用户在字典页手工加。按 `(dictType='expense_type', code)` 幂等：
 * 已有的一个字不改，重跑不写，已停用的不补回、不改成 active。
 */
export const EXPENSE_TYPE_SEED = [
  { code: 'SUPPLIER_PAYMENT', name: '供应商货款' },
  { code: 'AGENCY_BOOKKEEPING', name: '代理记账服务费' },
  { code: 'OFFICE_SUPPLIES', name: '办公用品类' },
  { code: 'INSTALLATION_SERVICE', name: '安装服务费' },
  { code: 'TRAVEL_REIMBURSEMENT', name: '差旅费报销' },
  { code: 'EMPLOYEE_SALARY', name: '员工工资' },
  { code: 'EXPRESS_FEE', name: '快递费用' },
  { code: 'ENTERTAINMENT', name: '招待费用' },
  { code: 'EQUIPMENT_PAYMENT', name: '设备款项' },
  { code: 'AUXILIARY_MATERIAL', name: '辅料类' },
  { code: 'PURCHASE_REIMBURSEMENT', name: '采购报销类' },
] as const;

export interface ExpenseTypeSeedReport {
  readonly inserted: readonly string[];
  readonly skipped: readonly string[];
}

export async function persistExpenseTypes(
  query: QueryAdapter,
): Promise<ExpenseTypeSeedReport> {
  const existing = new Set(
    (await query.selectFrom('bizDictEntries')
      .select(['code'])
      .where('dictType', '=', 'expense_type')
      .execute()).map((row) => row.code),
  );
  const inserted: string[] = [];
  const skipped: string[] = [];
  const now = new Date();
  for (const entry of EXPENSE_TYPE_SEED) {
    if (existing.has(entry.code)) {
      skipped.push(entry.code);
      continue;
    }
    await query.insertInto('bizDictEntries').values({
      id: randomUUID(),
      dictType: 'expense_type',
      code: entry.code,
      name: entry.name,
      rate: null,
      startDate: null,
      endDate: null,
      description: null,
      isDefault: false,
      sort: inserted.length + 1,
      status: 'active',
      createdById: 'seed-expense-types',
      createdAt: now,
      updatedAt: now,
    }).execute();
    inserted.push(entry.code);
  }
  return { inserted, skipped };
}

export default defineSeed({
  name: '202612010060_seed_expense_types',
  async run({ query }) {
    await persistExpenseTypes(query);
  },
});
