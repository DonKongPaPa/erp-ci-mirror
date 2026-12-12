import { randomUUID } from 'node:crypto';

import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * P0（2026-12-07）：客户 / 供应商联系人表单的四本系统默认清单。
 *
 * 出处：raw/项目决策/2026-11-27-调研-百卓轻云的功能清单（复刻用）.md:750
 * 「分类管理」一行原文「后四个是系统默认清单」：
 * - `social_media_type` 12 个（旧系统不可删改）：微信 | QQ | WhatsApp | Facebook | Instagram |
 *   YouTube | Telegram | Twitter | LinkedIn | Tiktok | 钉钉 | 旺旺
 * - `decision_role` 5 个：最终审核人 | 业务决策人 | 技术决策人 | 业务执行人 | 潜在影响人
 * - `company_scale` 6 档：1-5人 | 6-10人 | 11-50人 | 51-100人 | 101-500人 | 500人以上
 * - `contact_method` 6 个：电话 | 微信 | QQ | 在线会议 | 邮件 | 短信
 *
 * 同一行里 `customer_source` / `customer_tag` / `drawing_type` / `document_type` 原文是
 * 「暂无数据」，没有清单可补，本种子不编造。
 *
 * 名称来自证据；`code` 是新系统自己的稳定标识，取可读的英文缩写（不是旧系统给的）。
 * 客户与供应商共用同一批字典类型，因此只补一份。
 *
 * 这是新种子，不改已执行的 `202612070001_seed_customer_dict_values.ts`：
 * 框架对执行过的种子只警告校验和不一致，不会重跑，追加进去的值在已有环境里永远补不出来。
 *
 * 幂等：按 `(dictType, code)` 与 `(dictType, name)` 双键判重，已有的一个字不改，
 * 重跑不写；用户改过的名字不被覆盖，已停用的不补回 active。
 */
export const CONTACT_DICT_DEFAULT_SEED = [
  { dictType: 'social_media_type', code: 'WECHAT', name: '微信' },
  { dictType: 'social_media_type', code: 'QQ', name: 'QQ' },
  { dictType: 'social_media_type', code: 'WHATSAPP', name: 'WhatsApp' },
  { dictType: 'social_media_type', code: 'FACEBOOK', name: 'Facebook' },
  { dictType: 'social_media_type', code: 'INSTAGRAM', name: 'Instagram' },
  { dictType: 'social_media_type', code: 'YOUTUBE', name: 'YouTube' },
  { dictType: 'social_media_type', code: 'TELEGRAM', name: 'Telegram' },
  { dictType: 'social_media_type', code: 'TWITTER', name: 'Twitter' },
  { dictType: 'social_media_type', code: 'LINKEDIN', name: 'LinkedIn' },
  { dictType: 'social_media_type', code: 'TIKTOK', name: 'Tiktok' },
  { dictType: 'social_media_type', code: 'DINGTALK', name: '钉钉' },
  { dictType: 'social_media_type', code: 'WANGWANG', name: '旺旺' },
  { dictType: 'decision_role', code: 'FINAL_APPROVER', name: '最终审核人' },
  { dictType: 'decision_role', code: 'BUSINESS_DECISION_MAKER', name: '业务决策人' },
  { dictType: 'decision_role', code: 'TECHNICAL_DECISION_MAKER', name: '技术决策人' },
  { dictType: 'decision_role', code: 'BUSINESS_EXECUTOR', name: '业务执行人' },
  { dictType: 'decision_role', code: 'POTENTIAL_INFLUENCER', name: '潜在影响人' },
  { dictType: 'company_scale', code: 'SCALE_1_5', name: '1-5人' },
  { dictType: 'company_scale', code: 'SCALE_6_10', name: '6-10人' },
  { dictType: 'company_scale', code: 'SCALE_11_50', name: '11-50人' },
  { dictType: 'company_scale', code: 'SCALE_51_100', name: '51-100人' },
  { dictType: 'company_scale', code: 'SCALE_101_500', name: '101-500人' },
  { dictType: 'company_scale', code: 'SCALE_500_PLUS', name: '500人以上' },
  { dictType: 'contact_method', code: 'PHONE', name: '电话' },
  { dictType: 'contact_method', code: 'WECHAT', name: '微信' },
  { dictType: 'contact_method', code: 'QQ', name: 'QQ' },
  { dictType: 'contact_method', code: 'ONLINE_MEETING', name: '在线会议' },
  { dictType: 'contact_method', code: 'EMAIL', name: '邮件' },
  { dictType: 'contact_method', code: 'SMS', name: '短信' },
] as const;

export interface ContactDictValueSeedReport {
  readonly inserted: readonly string[];
  readonly skipped: readonly string[];
}

const keyOf = (entry: { readonly dictType: string; readonly code: string }): string =>
  `${entry.dictType}:${entry.code}`;

export async function persistContactDictDefaults(
  query: QueryAdapter,
): Promise<ContactDictValueSeedReport> {
  const dictTypes = [...new Set(CONTACT_DICT_DEFAULT_SEED.map((entry) => entry.dictType))];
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
  for (const entry of CONTACT_DICT_DEFAULT_SEED) {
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
      createdById: 'seed-contact-dict-defaults',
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
  name: '202612070002_seed_contact_dict_defaults',
  async run({ query }) {
    await persistContactDictDefaults(query);
  },
});
