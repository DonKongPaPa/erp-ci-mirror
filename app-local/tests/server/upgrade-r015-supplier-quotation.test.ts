// @vitest-environment node
import { expect, test } from 'vitest';

import {
  upgradeR015SupplierQuotation,
  type R015SupplierQuotationServices,
} from '../../cli/authz/upgrade-r015-supplier-quotation.js';

/**
 * R-071 条目 10 / R-015 升级命令：只给 purchase 补供应商报价四动作与页面 access；
 * 幂等、重跑不写、角色缺失跳过，别的角色一行不动。写入必须带读到的 revision。
 */
interface Grant {
  resource: { type: string; id: string };
  actions: { action: string; policy?: unknown }[];
}
function fakeSets(initial: Record<string, Grant[]>): {
  readonly services: R015SupplierQuotationServices;
  readonly updates: { key: string; grants: Grant[]; revision?: string }[];
  sets: Record<string, { revision: string; grants: Grant[] }>;
} {
  const sets = Object.fromEntries(
    Object.entries(initial).map(([key, grants]) => [key, { revision: `rev-${key}`, grants }]),
  ) as Record<string, { revision: string; grants: Grant[] }>;
  const updates: { key: string; grants: Grant[]; revision?: string }[] = [];
  const services = {
    authorization: {
      permissionSets: {
        list: async () => Object.entries(sets).map(([key, value]) => ({ key, ...value })),
        update: async (
          key: string,
          input: { grants: Grant[] },
          revision?: string,
        ) => {
          updates.push({ key, grants: input.grants, revision });
          sets[key] = { ...sets[key]!, grants: input.grants, revision: `${revision}-next` };
          return sets[key];
        },
      },
      compositeResources: {
        getAction: (id: string, action: string) =>
          id === 'supplierQuotations' && ['view', 'create', 'update', 'void'].includes(action)
            ? { name: action }
            : undefined,
      },
    },
  } as unknown as R015SupplierQuotationServices;
  return { services, updates, sets };
}

const SALES_GRANT: Grant = {
  resource: { type: 'composite', id: 'salesOrders' },
  actions: [{ action: 'view' }],
};

test('只给 purchase 补报价授权，带 revision 写入，重跑不写；销售一行不动', async () => {
  const { services, updates, sets } = fakeSets({
    purchase: [SALES_GRANT],
    sales: [SALES_GRANT],
  });
  const logs: string[] = [];
  const first = await upgradeR015SupplierQuotation(services, {
    info: (message) => logs.push(message),
  });
  expect(first.changed).toEqual(['purchase']);
  expect(first.unchanged).toEqual([]);
  expect(updates).toHaveLength(1);
  expect(updates[0]).toMatchObject({ key: 'purchase', revision: 'rev-purchase' });
  const composite = updates[0]!.grants.filter(
    (grant) => grant.resource.type === 'composite' && grant.resource.id === 'supplierQuotations',
  );
  expect(composite).toHaveLength(1);
  expect(composite[0]!.actions.map((entry) => entry.action).sort())
    .toEqual(['create', 'update', 'view', 'void']);
  const page = updates[0]!.grants.filter(
    (grant) => grant.resource.type === 'page' && grant.resource.id === 'supplierQuotations',
  );
  expect(page).toHaveLength(1);
  // 销售角色一行没动。
  expect(sets.sales!.grants).toEqual([SALES_GRANT]);
  expect(sets.sales!.revision).toBe('rev-sales');

  const second = await upgradeR015SupplierQuotation(services, {
    info: (message) => logs.push(message),
  });
  expect(second.changed).toEqual([]);
  expect(second.unchanged).toEqual(['purchase']);
  expect(updates).toHaveLength(1);
});

test('角色不存在时整条跳过；声明里缺动作时什么都不写', async () => {
  const missing = fakeSets({ sales: [SALES_GRANT] });
  const report = await upgradeR015SupplierQuotation(missing.services, { info: () => undefined });
  expect(report.missing).toEqual(['purchase']);
  expect(missing.updates).toHaveLength(0);

  const { services, updates } = fakeSets({ purchase: [SALES_GRANT] });
  const broken = {
    authorization: {
      permissionSets: (services as unknown as { authorization: { permissionSets: unknown } })
        .authorization.permissionSets,
      compositeResources: { getAction: () => undefined },
    },
  } as unknown as R015SupplierQuotationServices;
  const refused = await upgradeR015SupplierQuotation(broken, { info: () => undefined });
  expect(refused.changed).toEqual([]);
  expect(updates).toHaveLength(0);
});
