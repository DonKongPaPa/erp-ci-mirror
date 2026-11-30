import type { Knex } from 'knex';

import {
  PARTNER_ARCHIVE_TABLE,
  type PartnerSide,
} from '../../shared/partner-sides.js';

export {
  PARTNER_ARCHIVE_TABLE,
  partnerReasonsOfSide,
  partnerSideOfReason,
} from '../../shared/partner-sides.js';
export type { PartnerSide } from '../../shared/partner-sides.js';

/**
 * R-096 第一片：业务模块读往来单位的公共入口。
 *
 * 拆表后名称在 businessEntities 上，编码、状态与主联系人在两张档案表上：
 * - 有类型的引用（订单的 customerId / supplierId、报价的客户、对账的客户/供应商、
 *   质检与财务的供应商）直接按那一侧查；
 * - 没有类型的引用（stockDocs.partnerId、returnDocs.partnerId、outsourcingOrders.partnerId）
 *   按原因判侧（见 shared/partner-sides.ts），查不到时再退回另一侧 —— 旧数据里可能记着
 *   另一侧的 id，这样打印与列表上的名称不会因为拆表丢掉。
 *
 * 「主联系人姓名」取自 primaryContactId 指向的联系人；旧 partners.contactName 在迁移里
 * 已经补成联系人并回填。原因 → 侧的判断前后端共用同一份纯函数。
 */
export interface PartnerRef {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly status: string;
  readonly contactName: string | null;
  readonly phone: string | null;
}

interface PartnerRefRow {
  id: string;
  code: string;
  name: string;
  status: string;
  contactName: string | null;
  phone: string | null;
}

/**
 * 一侧档案 + 实体 + 主联系人姓名。调用方按需取列，这里一次给全（都是窄形状）。
 */
export async function partnerRefs(
  knex: Knex,
  side: PartnerSide,
  ids: readonly string[],
): Promise<Map<string, PartnerRef>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const table = PARTNER_ARCHIVE_TABLE[side];
  const rows = (await knex(`${table} as p`)
    .join('business_entities as e', 'e.id', 'p.entity_id')
    .leftJoin('contacts as pc', 'pc.id', 'p.primary_contact_id')
    .select(
      'p.id as id',
      'p.code as code',
      'e.name as name',
      // 客户没有状态列（第五片删掉了第一片暂留的那一列）：回包仍是旧形状，值恒为 active。
      side === 'suppliers' ? 'p.status as status' : knex.raw("'active' as status"),
      'pc.name as contactName',
      'e.phone as phone',
    )
    .whereIn('p.id', unique)) as PartnerRefRow[];
  return new Map(rows.map((row) => [row.id, row] as const));
}

export async function partnerRef(
  knex: Knex,
  side: PartnerSide,
  id: string,
): Promise<PartnerRef | undefined> {
  return (await partnerRefs(knex, side, [id])).get(id);
}

export interface PartnerNameRef {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

/**
 * 没有类型的引用：先查单据方向的一侧，缺的再查另一侧。
 * 返回旧形状的三列（id / code / name），与拆表前各列表回的形状一致。
 */
export async function anyPartnerRefs(
  knex: Knex,
  ids: readonly string[],
  preferred: PartnerSide,
): Promise<Map<string, PartnerNameRef>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const other: PartnerSide = preferred === 'customers' ? 'suppliers' : 'customers';
  const found = new Map<string, PartnerNameRef>();
  for (const side of [preferred, other]) {
    const missing = unique.filter((id) => !found.has(id));
    if (missing.length === 0) break;
    const rows = (await knex(`${PARTNER_ARCHIVE_TABLE[side]} as p`)
      .join('business_entities as e', 'e.id', 'p.entity_id')
      .select('p.id as id', 'p.code as code', 'e.name as name')
      .whereIn('p.id', missing)) as PartnerNameRef[];
    for (const row of rows) found.set(row.id, row);
  }
  return found;
}

/**
 * 列表 q 里的「往来单位名称匹配」子查询。outerColumn 是外层表的列（如
 * `sales_orders.customer_id`），只来自本仓库的常量、不是用户输入。
 */
export function partnerNameSubquery(
  knex: Knex,
  side: PartnerSide,
  outerColumn: string,
  term: string,
): Knex.QueryBuilder {
  return knex(`${PARTNER_ARCHIVE_TABLE[side]} as p`)
    .join('business_entities as e', 'e.id', 'p.entity_id')
    .select('p.id')
    .whereRaw(`p.id = ${outerColumn}`)
    .whereILike('e.name', `%${term}%`);
}
