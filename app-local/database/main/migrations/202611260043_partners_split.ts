import { randomUUID } from 'node:crypto';

import { defineMigration, type MigrationDefinition } from '@nocobase/db';
import type { Knex } from 'knex';

/**
 * R-096 第一片：往来单位拆成三层。
 *
 * 新表五张（旧表 partners / partnerContacts / partnerAddresses 冻结不删、不再写）：
 * - businessEntities：公司/个人本体，名称、税号、注册地址、电话、邮箱只存一份；
 * - customers / suppliers：两张业务档案，id 沿用原 partners.id（双向单位同一个 id、
 *   两张表各一行），各自挂到实体；
 * - contacts：联系人独立成表，ownerType + ownerId 归属一张档案；双向单位的旧联系人
 *   两份档案各复制一份；
 * - customerAddresses：客户交货地址，id 沿用原 partnerAddresses.id，只复制客户侧的。
 *
 * 实体合并只认完全一致：税号两边都有且相同，或都没有税号时名称完全相同 —— 并成一个
 * 实体、两条档案；其余各建一个实体，名称写法不同的同一家公司不硬并（并错会把两家的
 * 订单与对账混到一个名字下）。双向单位补发的 SU 号走 R-016 发号器的同一条语句
 * （迁移拿不到服务容器，语句与格式照 server/providers/codes.ts，日期按 Asia/Shanghai）。
 *
 * 数据拆分是幂等的：新表里已经有档案就整段跳过，重跑不重复写。旧表只读。
 * 「客户没有状态」是页面片的目标；本片适配层要保持 PATCH status 的既有行为，
 * 所以 customers 暂留一列 status（与供应商同形），第五片下线旧端点时再删。
 */
interface OldPartnerRow {
  id: string;
  code: string;
  name: string;
  is_customer: boolean;
  is_supplier: boolean;
  status: string;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  tax_id: string | null;
  note: string | null;
  created_by_id: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  customer_group_code: string | null;
  supplier_group_code: string | null;
  salesperson_user_id: string | null;
  buyer_user_id: string | null;
  payee_account_no: string | null;
  payee_bank_name: string | null;
  payee_bank_code: string | null;
}

interface OldContactRow {
  id: string;
  partner_id: string;
  name: string;
  title: string | null;
  phone: string | null;
  email: string | null;
  is_primary: boolean;
  // partner_contacts 现在没有时间列；有就用自己的，没有回落到所属单位的。
  created_at?: Date | string;
  updated_at?: Date | string;
}

interface OldAddressRow {
  id: string;
  partner_id: string;
  address: string;
  is_default: boolean;
  status: string;
  created_at: Date | string;
  updated_at: Date | string;
}

/** 迁移只拿得到 connection.client()；测试也会把真连接传进来。 */
interface MigrationConnectionLike {
  client<T = unknown>(): Promise<T>;
}

const text = (value: string | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

/** Asia/Shanghai 的八位自然日，与 server/providers/codes.ts 的 businessPeriod 同口径。 */
function businessPeriod(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (type: string): string =>
    parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}${part('month')}${part('day')}`;
}

/**
 * 补发一条 SU 号：与 DatabaseCodeService.nextCode 的语句、格式、周期逐字一致。
 * 迁移里拿不到服务容器，所以照抄那一条 SQL；原子性由同一条 INSERT ... ON CONFLICT 保证。
 * 旧环境里可能有绕过发号器写入的 SU 号（导入 / 手工），撞上就再领一个，不写重号。
 */
async function nextSupplierCode(knex: Knex, taken: ReadonlySet<string>): Promise<string> {
  for (;;) {
    const code = await takeSupplierCode(knex);
    if (!taken.has(code)) return code;
  }
}

async function takeSupplierCode(knex: Knex): Promise<string> {
  const period = businessPeriod(new Date());
  const result = await knex.raw<{
    rows?: readonly { last_no?: number | string }[];
  }>(
    `INSERT INTO code_sequences (prefix, period, last_no)
     VALUES (?, ?, 1)
     ON CONFLICT (prefix, period)
     DO UPDATE SET last_no = code_sequences.last_no + 1
     RETURNING last_no`,
    ['SU', period],
  );
  const seq = Number(result.rows?.[0]?.last_no);
  if (!Number.isSafeInteger(seq) || seq < 1) {
    throw new Error(`Unexpected last_no from code_sequences: ${String(seq)}`);
  }
  return `SU-${period}-${String(seq).padStart(4, '0')}`;
}

interface EntityGroup {
  readonly name: string;
  readonly taxId: string | null;
  readonly members: OldPartnerRow[];
}

/**
 * 实体合并：税号都有且相同，或都没有税号时名称完全相同 —— 并到同一组；其余各一组。
 * 逐行与已有的每一组比较（组内成员两两成立才并），因此三方传递的情形也能并。
 */
function groupIntoEntities(partners: readonly OldPartnerRow[]): EntityGroup[] {
  const groups: EntityGroup[] = [];
  for (const partner of partners) {
    const taxId = text(partner.tax_id);
    const match = groups.find((group) =>
      taxId !== null
        ? group.taxId === taxId
        : group.taxId === null && group.name === partner.name,
    );
    if (match === undefined) {
      groups.push({ name: partner.name, taxId, members: [partner] });
    } else {
      match.members.push(partner);
    }
  }
  return groups;
}

/** 联系人：旧行逐行复制到每张档案；再按旧 contactName 补一条主联系人并回填 primaryContactId。 */
async function copyContacts(
  knex: Knex,
  partner: OldPartnerRow,
  ownerType: 'customer' | 'supplier',
): Promise<string | null> {
  const oldRows = (await knex('partner_contacts')
    .select('*')
    .where({ partner_id: partner.id })
    .orderBy('id', 'asc')) as OldContactRow[];
  for (const contact of oldRows) {
    await knex('contacts').insert({
      id: randomUUID(),
      owner_type: ownerType,
      owner_id: partner.id,
      name: contact.name,
      title: contact.title,
      phone: contact.phone,
      email: contact.email,
      is_primary: contact.is_primary,
      created_at: contact.created_at ?? partner.created_at,
      updated_at: contact.updated_at ?? partner.updated_at,
    });
  }
  let rows = (await knex('contacts')
    .select('id', 'name', 'is_primary')
    .where({ owner_type: ownerType, owner_id: partner.id })
    .orderBy('id', 'asc')) as { id: string; name: string; is_primary: boolean }[];
  const contactName = text(partner.contact_name);
  let candidate = contactName === null
    ? undefined
    : rows.find((row) => row.name === contactName);
  if (contactName !== null && candidate === undefined) {
    // 旧 contactName 是列表上的「联系人」列：没有同名联系人时补一条，保证列表不改样。
    const id = randomUUID();
    await knex('contacts').insert({
      id,
      owner_type: ownerType,
      owner_id: partner.id,
      name: contactName,
      title: null,
      phone: null,
      email: null,
      is_primary: true,
      created_at: partner.created_at,
      updated_at: partner.updated_at,
    });
    rows = [...rows, { id, name: contactName, is_primary: true }];
    candidate = rows[rows.length - 1];
  }
  // primaryContactId 与 contacts.isPrimary 必须是同一条：挑中的那条置真，其余一律置假。
  const target = candidate ?? rows.find((row) => row.is_primary);
  if (target === undefined) return null;
  for (const row of rows) {
    const shouldBePrimary = row.id === target.id;
    if (row.is_primary !== shouldBePrimary) {
      await knex('contacts').where({ id: row.id }).update({ is_primary: shouldBePrimary });
    }
  }
  return target.id;
}

/**
 * 把旧表数据拆进新表。幂等守卫：customers 或 suppliers 里已有行就整段跳过。
 * 单独导出给迁移测试重跑一次，验证「不重复写」。
 */
export async function copyPartnersToSplitTables(
  connection: MigrationConnectionLike,
): Promise<void> {
  const knex = await connection.client<Knex>();
  const customerCount = Number(
    (await knex('customers').count<{ count?: string | number }>('* as count').first())?.count ?? 0,
  );
  const supplierCount = Number(
    (await knex('suppliers').count<{ count?: string | number }>('* as count').first())?.count ?? 0,
  );
  if (customerCount > 0 || supplierCount > 0) {
    return;
  }
  // 两张档案表都空而实体表非空：只可能是上一次迁移在「实体已插、档案未插」时中断留下的
  // 孤儿（合并前没有任何写入方碰新表）。先清掉，保证重跑后实体数等于预期、没有多余行。
  const entityCount = Number(
    (await knex('business_entities').count<{ count?: string | number }>('* as count').first())?.count ?? 0,
  );
  if (entityCount > 0) {
    await knex('business_entities').del();
  }
  const partners = (await knex('partners')
    .select('*')
    .orderBy('code', 'asc')
    .orderBy('id', 'asc')) as OldPartnerRow[];
  if (partners.length === 0) {
    return;
  }
  const groups = groupIntoEntities(partners);
  // 已占用的编码（旧表里的全部编码；补发的 SU 也加进来），补号时跳过。
  const takenCodes = new Set(partners.map((row) => row.code));
  const entityIdOf = new Map<string, string>();
  for (const group of groups) {
    const entityId = randomUUID();
    // 组内成员按「编码, id」排好；同税号但名称不同（改名、简称）时取最近修改的那条，
    // 并列取排在前面的。createdAt 取最早的一条，updatedAt 取被选中那条的。
    const latest = group.members.reduce((best, member) =>
      new Date(member.updated_at) > new Date(best.updated_at) ? member : best);
    const first = group.members.reduce((earliest, member) =>
      new Date(member.created_at) < new Date(earliest.created_at) ? member : earliest);
    await knex('business_entities').insert({
      id: entityId,
      name: latest.name,
      entity_type: 'company',
      unified_credit_code: group.taxId,
      registered_address: latest.address ?? null,
      phone: latest.phone ?? null,
      email: latest.email ?? null,
      created_at: first.created_at,
      updated_at: latest.updated_at,
    });
    for (const member of group.members) entityIdOf.set(member.id, entityId);
  }
  for (const partner of partners) {
    const entityId = entityIdOf.get(partner.id)!;
    if (partner.is_customer) {
      await knex('customers').insert({
        id: partner.id,
        entity_id: entityId,
        code: partner.code,
        customer_group_code: partner.customer_group_code,
        salesperson_user_id: partner.salesperson_user_id,
        note: partner.note,
        status: partner.status,
        primary_contact_id: null,
        created_by_id: partner.created_by_id,
        created_at: partner.created_at,
        updated_at: partner.updated_at,
      });
    }
    if (partner.is_supplier) {
      // 原来既是客户又是供应商的只有一条 CU 编码：供应商档案补发 SU 号，不拼假号。
      const code = partner.is_customer
        ? await nextSupplierCode(knex, takenCodes)
        : partner.code;
      takenCodes.add(code);
      await knex('suppliers').insert({
        id: partner.id,
        entity_id: entityId,
        code,
        supplier_group_code: partner.supplier_group_code,
        buyer_user_id: partner.buyer_user_id,
        payee_account_no: partner.payee_account_no,
        payee_bank_name: partner.payee_bank_name,
        payee_bank_code: partner.payee_bank_code,
        note: partner.note,
        status: partner.status,
        primary_contact_id: null,
        created_by_id: partner.created_by_id,
        created_at: partner.created_at,
        updated_at: partner.updated_at,
      });
    }
  }
  for (const partner of partners) {
    if (partner.is_customer) {
      const primaryContactId = await copyContacts(knex, partner, 'customer');
      if (primaryContactId !== null) {
        await knex('customers')
          .where({ id: partner.id })
          .update({ primary_contact_id: primaryContactId });
      }
    }
    if (partner.is_supplier) {
      const primaryContactId = await copyContacts(knex, partner, 'supplier');
      if (primaryContactId !== null) {
        await knex('suppliers')
          .where({ id: partner.id })
          .update({ primary_contact_id: primaryContactId });
      }
    }
  }
  // 交货地址只有客户有；供应商的旧地址（历史数据）不复制，留在冻结的旧表里。
  const addresses = (await knex('partner_addresses')
    .select('*')
    .orderBy('id', 'asc')) as OldAddressRow[];
  const customerIds = new Set(partners.filter((row) => row.is_customer).map((row) => row.id));
  for (const address of addresses) {
    if (!customerIds.has(address.partner_id)) continue;
    await knex('customer_addresses').insert({
      id: address.id,
      customer_id: address.partner_id,
      address: address.address,
      is_default: address.is_default,
      status: address.status,
      created_at: address.created_at,
      updated_at: address.updated_at,
    });
  }
}

const migration: MigrationDefinition = defineMigration({
  name: '202611260043_partners_split',
  async up({ builder, connection }) {
    await builder.createCollection('businessEntities', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('name', { length: 128 }).notNull();
      collection.string('entityType', { length: 16 }).notNull().defaultTo('company');
      collection.string('unifiedCreditCode', { length: 64 }).nullable();
      collection.string('registeredAddress', { length: 512 }).nullable();
      collection.string('phone', { length: 64 }).nullable();
      collection.string('email', { length: 254 }).nullable();
      collection.datetimeTz('createdAt').notNull();
      collection.datetimeTz('updatedAt').notNull();
      collection.primary('id', { name: 'pk_business_entities' });
      collection.unique('unifiedCreditCode', {
        name: 'uq_business_entities_unified_credit_code',
      });
      collection.index('name', { name: 'ix_business_entities_name' });
    });

    await builder.createCollection('customers', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('entityId', { length: 64 }).notNull();
      collection.string('code', { length: 32 }).notNull();
      collection.string('customerGroupCode', { length: 32 }).nullable();
      collection.string('salespersonUserId', { length: 64 }).nullable();
      collection.string('note', { length: 2000 }).nullable();
      // 设计里客户没有状态；本片适配层要保持 PATCH status 的既有行为，暂留一列。
      collection.string('status', { length: 16 }).notNull().defaultTo('active');
      collection.string('primaryContactId', { length: 64 }).nullable();
      collection.string('createdById', { length: 64 }).nullable();
      collection.datetimeTz('createdAt').notNull();
      collection.datetimeTz('updatedAt').notNull();
      collection.primary('id', { name: 'pk_customers' });
      collection.unique('code', { name: 'uq_customers_code' });
      collection.index('customerGroupCode', { name: 'ix_customers_customer_group' });
      collection.index('salespersonUserId', { name: 'ix_customers_salesperson' });
    });

    await builder.createCollection('suppliers', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('entityId', { length: 64 }).notNull();
      collection.string('code', { length: 32 }).notNull();
      collection.string('supplierGroupCode', { length: 32 }).nullable();
      collection.string('buyerUserId', { length: 64 }).nullable();
      collection.string('payeeAccountNo', { length: 64 }).nullable();
      collection.string('payeeBankName', { length: 128 }).nullable();
      collection.string('payeeBankCode', { length: 32 }).nullable();
      collection.string('note', { length: 2000 }).nullable();
      collection.string('status', { length: 16 }).notNull().defaultTo('active');
      collection.string('primaryContactId', { length: 64 }).nullable();
      collection.string('createdById', { length: 64 }).nullable();
      collection.datetimeTz('createdAt').notNull();
      collection.datetimeTz('updatedAt').notNull();
      collection.primary('id', { name: 'pk_suppliers' });
      collection.unique('code', { name: 'uq_suppliers_code' });
      collection.index('supplierGroupCode', { name: 'ix_suppliers_supplier_group' });
      collection.index('buyerUserId', { name: 'ix_suppliers_buyer' });
    });

    await builder.createCollection('contacts', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('ownerType', { length: 16 }).notNull();
      collection.string('ownerId', { length: 64 }).notNull();
      collection.string('name', { length: 128 }).notNull();
      collection.string('title', { length: 128 }).nullable();
      collection.string('phone', { length: 64 }).nullable();
      collection.string('email', { length: 254 }).nullable();
      collection.boolean('isPrimary').notNull().defaultTo(false);
      collection.datetimeTz('createdAt').notNull();
      collection.datetimeTz('updatedAt').notNull();
      collection.primary('id', { name: 'pk_contacts' });
      collection.index(['ownerType', 'ownerId'], { name: 'ix_contacts_owner' });
    });

    await builder.createCollection('customerAddresses', (collection) => {
      collection.string('id', { length: 64 }).notNull();
      collection.string('customerId', { length: 64 }).notNull();
      collection.string('address', { length: 512 }).notNull();
      collection.boolean('isDefault').notNull().defaultTo(false);
      collection.string('status', { length: 16 }).notNull().defaultTo('active');
      collection.datetimeTz('createdAt').notNull();
      collection.datetimeTz('updatedAt').notNull();
      collection.primary('id', { name: 'pk_customer_addresses' });
      collection.index(['customerId', 'status'], {
        name: 'ix_customer_addresses_customer',
      });
    });

    await copyPartnersToSplitTables(connection);
  },
  async down({ builder }) {
    await builder.dropCollection('customerAddresses');
    await builder.dropCollection('contacts');
    await builder.dropCollection('suppliers');
    await builder.dropCollection('customers');
    await builder.dropCollection('businessEntities');
  },
});

export default migration;
