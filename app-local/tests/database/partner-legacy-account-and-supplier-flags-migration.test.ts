// @vitest-environment node
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { Knex } from 'knex';
import { describe, expect } from 'vitest';

/**
 * RS-CUS-013 / RS-PUR-012 / RS-PUR-007：本片新增的四列。
 * 只断言本片列：两侧 legacyAccount 与供应商的两枚状态标记，均可空、无库级默认值、老行不回填。
 */
const sources = [{
  packageName: 'partner-legacy-account-and-supplier-flags-migration-test',
  directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
}];

const OLD_CUSTOMER_ID = `cu-legacy-${Math.random().toString(36).slice(2, 10)}`;
const OLD_SUPPLIER_ID = `su-legacy-${Math.random().toString(36).slice(2, 10)}`;

describe('RS-CUS-013 / RS-PUR-012 / RS-PUR-007 绑定账号与供应商状态迁移', () => {
  describeMigration('202612010064_partner_legacy_account_and_supplier_flags', {
    sources,
    before: async ({ connection }) => {
      const now = '2026-12-03T06:00:00.000Z';
      await connection.query.insertInto('customers').values({
        id: OLD_CUSTOMER_ID,
        entity_id: `entity-${OLD_CUSTOMER_ID}`,
        code: `CU-LEGACY-${OLD_CUSTOMER_ID.slice(-4).toUpperCase()}`,
        created_at: now,
        updated_at: now,
      }).execute();
      await connection.query.insertInto('suppliers').values({
        id: OLD_SUPPLIER_ID,
        entity_id: `entity-${OLD_SUPPLIER_ID}`,
        code: `SU-LEGACY-${OLD_SUPPLIER_ID.slice(-4).toUpperCase()}`,
        status: 'active',
        created_at: now,
        updated_at: now,
      }).execute();
    },
    up: async ({ connection, expectCollection }) => {
      await expectCollection('customers').toHaveField('legacyAccount', {
        type: 'string', nullable: true,
      });
      for (const field of ['legacyAccount', 'hiddenFromMall', 'isRecommended']) {
        await expectCollection('suppliers').toHaveField(field, {
          type: field === 'legacyAccount' ? 'string' : 'boolean', nullable: true,
        });
      }
      const knex = await connection.client<Knex>();
      for (const [table, column] of [
        ['customers', 'legacy_account'],
        ['suppliers', 'legacy_account'],
        ['suppliers', 'hidden_from_mall'],
        ['suppliers', 'is_recommended'],
      ] as const) {
        const result = await knex.raw<{
          rows?: { column_default: string | null; is_nullable: string }[];
        }>(
          `select column_default, is_nullable from information_schema.columns
             where table_schema = current_schema()
               and table_name = '${table}' and column_name = '${column}'`,
        );
        expect(result.rows?.[0]?.is_nullable, `${table}.${column} 可空`).toBe('YES');
        expect(result.rows?.[0]?.column_default, `${table}.${column} 不设库级默认值`)
          .toBeNull();
      }
      const customer = await connection.query.selectFrom('customers')
        .selectAll().where('id', '=', OLD_CUSTOMER_ID).executeTakeFirstOrThrow();
      const supplier = await connection.query.selectFrom('suppliers')
        .selectAll().where('id', '=', OLD_SUPPLIER_ID).executeTakeFirstOrThrow();
      expect(customer.legacyAccount, '老客户行不回填').toBeNull();
      expect(supplier.legacyAccount, '老供应商行不回填').toBeNull();
      expect(supplier.hiddenFromMall, '老供应商行不回填').toBeNull();
      expect(supplier.isRecommended, '老供应商行不回填').toBeNull();
    },
    down: async ({ expectCollection }) => {
      await expectCollection('customers').not.toHaveField('legacyAccount');
      for (const field of ['legacyAccount', 'hiddenFromMall', 'isRecommended'])
        await expectCollection('suppliers').not.toHaveField(field);
    },
  });
});
