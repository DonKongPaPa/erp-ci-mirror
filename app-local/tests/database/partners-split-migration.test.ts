import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { describe, expect, test } from 'vitest';

import splitMigration, {
  copyPartnersToSplitTables,
} from '../../database/main/migrations/202611260043_partners_split.js';

/**
 * R-096 第一片：往来单位拆成实体 / 客户档案 / 供应商档案 / 联系人 / 客户交货地址。
 *
 * 先按 R-014 的旧表造五种数据，再跑新迁移：
 * - 只客户、只供应商、既是客户又是供应商（一个 id 两张档案）；
 * - 名称与税号都相同的两条（并成一个实体、两条档案）；
 * - 同一家公司名称写法不同的两条（保持两个实体，不硬并）。
 * id 全部沿用、联系人逐行复制（双向单位两份档案各一份）、供应商补发 SU 号、
 * 交货地址只复制客户的；旧表一行不动。最后再跑一次数据拆分，断言不重复写。
 */
const sources = [
  {
    packageName: 'partners-split-migration-test',
    directory: path.resolve(
      import.meta.dirname,
      '../../database/main/migrations',
    ),
  },
];

const NOW = '2026-11-29T02:00:00.000Z';

interface PartnerSeed {
  id: string;
  code: string;
  name: string;
  isCustomer: boolean;
  isSupplier: boolean;
  status?: string;
  taxId?: string | null;
  contactName?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  customerGroupCode?: string | null;
  supplierGroupCode?: string | null;
  salespersonUserId?: string | null;
  buyerUserId?: string | null;
  payeeAccountNo?: string | null;
  payeeBankName?: string | null;
  payeeBankCode?: string | null;
  note?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

const PARTNERS: readonly PartnerSeed[] = [
  {
    id: 'p-customer', code: 'CU-20261129-0001', name: '客户甲（编造）',
    isCustomer: true, isSupplier: false, taxId: 'TAX-CUSTOMER',
    contactName: '客户甲主联系人（编造）', phone: '000-0001', email: 'a@example.test',
    address: '客户甲注册地址（编造）', customerGroupCode: 'CG-01',
    salespersonUserId: 'sales-user', note: '客户备注',
  },
  {
    id: 'p-supplier', code: 'SU-LEGACY-0001', name: '供应商乙（编造）',
    isCustomer: false, isSupplier: true, taxId: 'TAX-SUPPLIER',
    supplierGroupCode: 'SG-01', buyerUserId: 'buy-user',
    payeeAccountNo: 'ACC-0001', payeeBankName: '测试银行', payeeBankCode: 'AB12CD34',
    note: '供应商备注', contactName: '供应商主联系人',
  },
  {
    // 同一个税号、名称不同、修改时间一前一后：实体取最近修改那条的名称。
    id: 'p-renamed-old', code: 'CU-20261129-0006', name: '改名前的名称',
    isCustomer: true, isSupplier: false, taxId: 'TAX-RENAMED',
    contactName: '新主联系人',
    createdAt: '2026-11-01T01:00:00.000Z', updatedAt: '2026-11-20T01:00:00.000Z',
  },
  {
    id: 'p-renamed-new', code: 'SU-LEGACY-0003', name: '改名后的名称',
    isCustomer: false, isSupplier: true, taxId: 'TAX-RENAMED',
    address: '改名后注册地址（编造）', phone: '000-0300', email: 'renamed@example.test',
    createdAt: '2026-11-02T01:00:00.000Z', updatedAt: '2026-11-28T01:00:00.000Z',
  },
  {
    id: 'p-both', code: 'CU-20261129-0002', name: '双向丙（编造）',
    isCustomer: true, isSupplier: true, taxId: 'TAX-BOTH',
    customerGroupCode: 'CG-02', supplierGroupCode: 'SG-02', note: '双向备注',
  },
  {
    id: 'p-same-1', code: 'CU-20261129-0003', name: '同税号丁（编造）',
    isCustomer: true, isSupplier: false, taxId: 'TAX-SAME',
  },
  {
    id: 'p-same-2', code: 'SU-LEGACY-0002', name: '同税号丁（编造）',
    isCustomer: false, isSupplier: true, taxId: 'TAX-SAME',
  },
  {
    id: 'p-spell-1', code: 'CU-20261129-0004', name: '同一家戊公司',
    isCustomer: true, isSupplier: false, taxId: null,
  },
  {
    id: 'p-spell-2', code: 'CU-20261129-0005', name: '同一家戊公司华东分部',
    isCustomer: true, isSupplier: false, taxId: null,
  },
];

const CONTACTS = [
  { id: 'c-a', partnerId: 'p-customer', name: '客户甲联系人（编造）', title: '经理', isPrimary: true },
  { id: 'c-both-1', partnerId: 'p-both', name: '双向联系人一（编造）', title: '采购', isPrimary: true },
  { id: 'c-both-2', partnerId: 'p-both', name: '双向联系人二（编造）', title: null, isPrimary: false },
  // 情形 a：contactName 命中的就是主联系人，保持它、只清掉别的。
  { id: 'c-sup', partnerId: 'p-supplier', name: '供应商主联系人', title: '采购', isPrimary: true },
  // 情形 b：contactName 命中的是非主联系人，要把原来的主联系人清掉、命中这条置真。
  { id: 'c-renamed-old', partnerId: 'p-renamed-old', name: '旧主联系人', title: null, isPrimary: true },
  { id: 'c-renamed-new', partnerId: 'p-renamed-old', name: '新主联系人', title: null, isPrimary: false },
];

const ADDRESSES = [
  { id: 'addr-customer', partnerId: 'p-customer', address: '客户甲交货地址（编造）', isDefault: true },
  { id: 'addr-both', partnerId: 'p-both', address: '双向丙交货地址（编造）', isDefault: false },
  // 供应商的旧地址不属于客户侧，迁移不该复制。
  { id: 'addr-supplier', partnerId: 'p-supplier', address: '供应商乙旧地址（编造）', isDefault: true },
];

async function seedOldTables(connection: {
  query: {
    insertInto(table: string): {
      values(row: Record<string, unknown>): { execute(): Promise<unknown> };
    };
  };
}): Promise<void> {
  for (const partner of PARTNERS) {
    await connection.query
      .insertInto('partners')
      .values({
        id: partner.id,
        code: partner.code,
        name: partner.name,
        isCustomer: partner.isCustomer,
        isSupplier: partner.isSupplier,
        status: partner.status ?? 'active',
        contactName: partner.contactName ?? null,
        phone: partner.phone ?? null,
        email: partner.email ?? null,
        address: partner.address ?? null,
        taxId: partner.taxId ?? null,
        note: partner.note ?? null,
        createdById: 'seed-user',
        createdAt: partner.createdAt ?? NOW,
        updatedAt: partner.updatedAt ?? NOW,
        customerGroupCode: partner.customerGroupCode ?? null,
        supplierGroupCode: partner.supplierGroupCode ?? null,
        salespersonUserId: partner.salespersonUserId ?? null,
        buyerUserId: partner.buyerUserId ?? null,
        payeeAccountNo: partner.payeeAccountNo ?? null,
        payeeBankName: partner.payeeBankName ?? null,
        payeeBankCode: partner.payeeBankCode ?? null,
      })
      .execute();
  }
  for (const contact of CONTACTS) {
    await connection.query
      .insertInto('partner_contacts')
      .values({
        id: contact.id,
        partnerId: contact.partnerId,
        name: contact.name,
        title: contact.title,
        phone: null,
        email: null,
        isPrimary: contact.isPrimary,
      })
      .execute();
  }
  for (const address of ADDRESSES) {
    await connection.query
      .insertInto('partner_addresses')
      .values({
        id: address.id,
        partnerId: address.partnerId,
        address: address.address,
        isDefault: address.isDefault,
        status: 'active',
        createdAt: NOW,
        updatedAt: NOW,
      })
      .execute();
  }
}

const countOf = async (
  connection: { query: { selectFrom(table: string): { execute(): Promise<unknown[]> } } },
  table: string,
): Promise<number> => (await connection.query.selectFrom(table).execute()).length;

describe('R-096 第一片：往来单位拆表的迁移', () => {
  describeMigration('202611260043_partners_split', {
    sources,
    before: async ({ connection }) => {
      await seedOldTables(connection as never);
    },
    up: async ({ connection, expectCollection }) => {
      // 五张新表都在，旧三张仍在。
      for (const table of [
        'businessEntities', 'customers', 'suppliers', 'contacts', 'customerAddresses',
      ]) {
        await expectCollection(table).toExist();
      }
      for (const table of ['partners', 'partnerContacts', 'partnerAddresses']) {
        await expectCollection(table).toExist();
      }

      const customers = (await connection.query
        .selectFrom('customers').selectAll().execute()) as { id: string; code: string }[];
      const suppliers = (await connection.query
        .selectFrom('suppliers').selectAll().execute()) as {
          id: string; code: string; entityId: string; status: string;
        }[];
      const entities = (await connection.query
        .selectFrom('business_entities').selectAll().execute()) as {
          id: string; name: string; unifiedCreditCode: string | null;
        }[];

      // id 全部沿用；客户与供应商两张表各按标志建档案。
      expect(customers.map((row) => row.id).sort()).toEqual([
        'p-both', 'p-customer', 'p-renamed-old', 'p-same-1', 'p-spell-1', 'p-spell-2',
      ]);
      expect(suppliers.map((row) => row.id).sort()).toEqual([
        'p-both', 'p-renamed-new', 'p-same-2', 'p-supplier',
      ]);

      // 五种数据 + 同名同税号一组：4 个单实体 + 第五种两个实体 + 改名前后的一个实体。
      expect(entities).toHaveLength(7);
      const entityOf = (id: string, side: 'customers' | 'suppliers'): string => {
        const row = (side === 'customers' ? customers : suppliers).find((entry) => entry.id === id);
        expect(row, `${id} 的档案`).toBeDefined();
        return (row as unknown as { entityId: string }).entityId;
      };
      // 名称与税号都相同的两条并成一个实体。
      expect(entityOf('p-same-1', 'customers')).toBe(entityOf('p-same-2', 'suppliers'));
      // 名称写法不同的两条（一条多一个分部后缀）保持两个实体，模糊匹配也不能并。
      expect(entityOf('p-spell-1', 'customers')).not.toBe(entityOf('p-spell-2', 'customers'));
      // 既是客户又是供应商：同一个 id 两张档案，挂到同一个实体。
      expect(entityOf('p-both', 'customers')).toBe(entityOf('p-both', 'suppliers'));

      // 同税号但名称不同的两条：一个实体，实体信息取最近修改的那条（名称、地址、电话、邮箱）。
      expect(entityOf('p-renamed-old', 'customers')).toBe(
        entityOf('p-renamed-new', 'suppliers'),
      );
      const renamedEntity = entities.find(
        (row) => row.id === entityOf('p-renamed-old', 'customers'),
      ) as { name: string; registeredAddress: string | null; phone: string | null; email: string | null };
      expect(renamedEntity.name).toBe('改名后的名称');
      expect(renamedEntity.registeredAddress).toBe('改名后注册地址（编造）');
      expect(renamedEntity.phone).toBe('000-0300');
      expect(renamedEntity.email).toBe('renamed@example.test');

      // 编码：客户沿用原 CU；双向单位的供应商档案补一条发号器格式的 SU。
      const bothSupplier = suppliers.find((row) => row.id === 'p-both')!;
      expect(bothSupplier.code).toMatch(/^SU-\d{8}-\d{4}$/u);
      expect(customers.find((row) => row.id === 'p-both')!.code).toBe('CU-20261129-0002');
      // 发号器真的被用过：SU 计数器前进，补发的号取自这条序列（迁移回滚重跑会再领一次，
      // 所以断言「序号不超过计数器」而不是写死 1）。
      const sequences = (await connection.query
        .selectFrom('code_sequences').selectAll().execute()) as {
          prefix: string; lastNo: number | string;
        }[];
      const lastNo = Number(sequences.find((row) => row.prefix === 'SU')?.lastNo);
      expect(lastNo).toBeGreaterThanOrEqual(1);
      expect(Number(bothSupplier.code.split('-')[2])).toBeLessThanOrEqual(lastNo);
      expect(bothSupplier.status).toBe('active');

      // 实体上存一份公司信息：税号、地址、电话；联系人不在实体上。
      const bothEntity = entities.find(
        (row) => row.id === entityOf('p-both', 'customers'),
      )!;
      expect(bothEntity.unifiedCreditCode).toBe('TAX-BOTH');

      // 联系人逐行复制：双向单位的联系人两份档案各得一份；带 contactName 的客户多一条主联系人。
      const contacts = (await connection.query
        .selectFrom('contacts').selectAll().execute()) as {
          id: string; ownerType: string; ownerId: string; name: string; isPrimary: boolean;
        }[];
      const bothContacts = contacts.filter((row) => row.ownerId === 'p-both');
      expect(bothContacts.filter((row) => row.ownerType === 'customer')).toHaveLength(2);
      expect(bothContacts.filter((row) => row.ownerType === 'supplier')).toHaveLength(2);
      const customerContacts = contacts.filter((row) => row.ownerId === 'p-customer');
      // 旧 partnerContacts 一行 + 旧 contactName 一行（不与已有联系人重名）。
      expect(customerContacts).toHaveLength(2);
      expect(customerContacts.some((row) => row.name === '客户甲联系人（编造）')).toBe(true);
      expect(customerContacts.some((row) => row.name === '客户甲主联系人（编造）')).toBe(true);

      // 主联系人只有一种说法：每张档案下至多一条 isPrimary，且 primaryContactId 指向它。
      const primaryOf = (
        side: 'customer' | 'supplier',
        ownerId: string,
      ): { id: string; name: string } | undefined =>
        contacts.find((row) => row.ownerType === side && row.ownerId === ownerId && row.isPrimary);
      const archivePrimary = (side: 'customers' | 'suppliers', id: string): string | null =>
        ((side === 'customers' ? customers : suppliers).find((row) => row.id === id) as unknown as {
          primaryContactId: string | null;
        }).primaryContactId;
      for (const [ownerType, side, rows] of [
        ['customer', 'customers', customers],
        ['supplier', 'suppliers', suppliers],
      ] as const) {
        for (const archive of rows) {
          const own = contacts.filter(
            (row) => row.ownerType === ownerType && row.ownerId === archive.id,
          );
          const primaries = own.filter((row) => row.isPrimary);
          expect(primaries.length, `${ownerType}/${archive.id} 至多一条主联系人`).toBeLessThanOrEqual(1);
          const primaryId = archivePrimary(side, archive.id);
          if (own.length === 0) {
            expect(primaryId, `${ownerType}/${archive.id} 没有联系人时主联系人应为空`).toBeNull();
          } else if (primaries.length === 1) {
            expect(primaryId, `${ownerType}/${archive.id} 的 primaryContactId 应指向主联系人`).toBe(
              primaries[0]!.id,
            );
          }
        }
      }
      // 情形 a：contactName 命中的就是主联系人 → 仍是它。
      expect(primaryOf('supplier', 'p-supplier')?.name).toBe('供应商主联系人');
      // 情形 b：contactName 命中的是非主联系人 → 它改为主联系人，原来那条被清掉。
      expect(primaryOf('customer', 'p-renamed-old')?.name).toBe('新主联系人');
      expect(
        contacts.find(
          (row) => row.ownerType === 'customer' && row.ownerId === 'p-renamed-old'
            && row.name === '旧主联系人',
        )?.isPrimary,
        '旧主联系人应被取消',
      ).toBe(false);
      // 情形 c：contactName 对不上任何一条 → 补建的那条是主联系人，旧主联系人被清掉。
      expect(primaryOf('customer', 'p-customer')?.name).toBe('客户甲主联系人（编造）');
      expect(
        contacts.find(
          (row) => row.ownerType === 'customer' && row.ownerId === 'p-customer'
            && row.name === '客户甲联系人（编造）',
        )?.isPrimary,
      ).toBe(false);
      // 情形 d：没有 contactName → 沿用原来的主联系人（双向单位两份档案各一条）。
      expect(primaryOf('customer', 'p-both')?.name).toBe('双向联系人一（编造）');
      expect(primaryOf('supplier', 'p-both')?.name).toBe('双向联系人一（编造）');

      // 交货地址只复制客户的；供应商旧地址不复制，id 沿用。
      const addresses = (await connection.query
        .selectFrom('customer_addresses').selectAll().execute()) as {
          id: string; customerId: string;
        }[];
      expect(addresses.map((row) => row.id).sort()).toEqual(['addr-both', 'addr-customer']);
      expect(addresses.every((row) => ['p-both', 'p-customer'].includes(row.customerId))).toBe(true);

      // 旧表一行没动（迁移只读旧表）。
      expect(await countOf(connection as never, 'partners')).toBe(PARTNERS.length);
      expect(await countOf(connection as never, 'partner_contacts')).toBe(CONTACTS.length);
      expect(await countOf(connection as never, 'partner_addresses')).toBe(ADDRESSES.length);

      // 已有数据再跑一次拆分不重复写（迁移本身的幂等守卫）。
      await copyPartnersToSplitTables(connection as never);
      expect(await countOf(connection as never, 'customers')).toBe(customers.length);
      expect(await countOf(connection as never, 'suppliers')).toBe(suppliers.length);
      expect(await countOf(connection as never, 'business_entities')).toBe(entities.length);
      expect(await countOf(connection as never, 'contacts')).toBe(contacts.length);
      expect(await countOf(connection as never, 'customer_addresses')).toBe(addresses.length);

      // 模拟「只插了实体就中断」：清掉全部档案与联系人/地址、留下实体，再跑一次拆分。
      // 守卫应把孤儿实体清掉再重建，实体数等于预期而不是翻倍。
      // 测试库是 Postgres；QueryAdapter 拒绝无 WHERE 的 DELETE，这里直接用物理 SQL 清表。
      const client = await (connection as unknown as {
        client(): Promise<{ raw(sql: string): Promise<unknown> }>;
      }).client();
      for (const table of ['contacts', 'customer_addresses', 'suppliers', 'customers']) {
        await client.raw(`delete from ${table}`);
      }
      expect(await countOf(connection as never, 'business_entities')).toBe(entities.length);
      await copyPartnersToSplitTables(connection as never);
      expect(await countOf(connection as never, 'business_entities')).toBe(entities.length);
      expect(await countOf(connection as never, 'customers')).toBe(customers.length);
      expect(await countOf(connection as never, 'suppliers')).toBe(suppliers.length);
      expect(await countOf(connection as never, 'contacts')).toBe(contacts.length);
      expect(await countOf(connection as never, 'customer_addresses')).toBe(addresses.length);
      const rebuilt = (await connection.query
        .selectFrom('business_entities').selectAll().execute()) as {
          id: string; name: string;
        }[];
      // 实体是重新生成的（旧 id 已删），按名称找到那条并确认仍取最近修改的名称。
      expect(
        rebuilt.filter((row) => row.name === '改名后的名称'),
        '重建后仍取最近修改那条的名称',
      ).toHaveLength(1);
    },
    down: async ({ expectCollection }) => {
      for (const table of [
        'businessEntities', 'customers', 'suppliers', 'contacts', 'customerAddresses',
      ]) {
        await expectCollection(table).not.toExist();
      }
      // 旧表回滚后仍在（冻结不删）。
      for (const table of ['partners', 'partnerContacts', 'partnerAddresses']) {
        await expectCollection(table).toExist();
      }
    },
  });

  test('迁移定义可被加载，数据拆分函数单独存在（便于幂等测试）', () => {
    expect(splitMigration.name).toBe('202611260043_partners_split');
    expect(typeof copyPartnersToSplitTables).toBe('function');
  });
});
