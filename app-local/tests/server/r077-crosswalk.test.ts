// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'vitest';

import { businessPermissionSets } from '../../database/main/seeds/202611240001_seed_business_permission_sets.js';
import { docPrintPermissionSets } from '../../database/main/seeds/202611280006_seed_doc_print_grants.js';
import {
  r077Find,
  r077GrantFacts,
  r077ResourceFacts,
} from './r077-crosswalk-fixture.js';

/**
 * R-077：把设计文档《R-077 权限照旧系统核对与补齐》的对照结论钉成测试。
 *
 * 只钉对照表写明「必须有 / 必须没有」的那几格，不钉角色的整份授权清单 —— 后续
 * 补齐片（P-1…P-7）会给角色加别的授权，整份清单的断言会过时。每条断言都写明
 * 出处是对照表的哪一行。
 */

const SEEDS_DIR = fileURLToPath(
  new URL('../../database/main/seeds/', import.meta.url),
);
const R075_GUARD = fileURLToPath(
  new URL('../database/seeds-immutable.test.ts', import.meta.url),
);
const BASE_SEED = '202611240001_seed_business_permission_sets.ts';

/** 对照表 32 行，覆盖清单 4.2 的 37 个模块；每行带归类与依据。 */
const CROSSWALK = [
  {
    modules: ['采购价'],
    category: '已覆盖',
    reason: '两个独立只读基准价动作按角色隔列',
  },
  {
    modules: ['销售价'],
    category: '已覆盖',
    reason: '价格用独立只读动作，不给整项读',
  },
  {
    modules: ['物品'],
    category: '要补',
    reason: 'view 给采购销售，manage 只 root；删除取舍、导出 P-6',
  },
  {
    modules: ['多级bom'],
    category: '还没做',
    reason: '归 R-019 第二片，导出随片再定',
  },
  {
    modules: ['供应商'],
    category: '要补',
    reason: '采购拿 view/create/update；删除取舍、导出 P-6',
  },
  {
    modules: ['客户'],
    category: '要补',
    reason: '销售拿 view/create/update；详细信息禁用、导出 P-6',
  },
  {
    modules: ['设备', '模具'],
    category: '还没做',
    reason: '复刻波 5，客户未开通',
  },
  {
    modules: ['质检管理'],
    category: '还没做',
    reason: '三道检验归 R-070；整组没勾仍照制度做',
  },
  {
    modules: ['应收对账单', '应付对账单'],
    category: '还没做',
    reason: '归 R-065 后一片',
  },
  {
    modules: ['委外生产'],
    category: '取舍',
    reason: 'Q60 委外不做，等用户确认',
  },
  {
    modules: ['采购订单'],
    category: '已覆盖',
    reason: '六个动作给采购；仓管 receive、财务 financeView',
  },
  {
    modules: ['销售订单'],
    category: '已覆盖',
    reason: '六个动作给销售；仓管 ship，不拿价格',
  },
  {
    modules: ['图纸管理', '文档管理'],
    category: '还没做',
    reason: '归 R-067；范围键未落地前不先给整项读',
  },
  {
    modules: ['MRP'],
    category: '还没做 + 取舍',
    reason: '归 R-024 预案；删除不照搬',
  },
  { modules: ['请购单'], category: '还没做', reason: '归 R-021 加片' },
  { modules: ['目标管理'], category: '还没做', reason: '复刻波 4，零记录' },
  {
    modules: ['报价单/报价计算器'],
    category: '还没做',
    reason: '归 R-022 加片',
  },
  {
    modules: ['入库单'],
    category: '已覆盖',
    reason: '仓管读写过账作废；build 仓库只 root，删除用 stockVoid',
  },
  {
    modules: ['出库单'],
    category: '已覆盖',
    reason: '同入库；销售出库过账靠来源订单，不靠授权放行',
  },
  {
    modules: ['盘点单'],
    category: '还没做',
    reason: '归 R-020 第二片；岗位落 P-3',
  },
  { modules: ['调拨单'], category: '还没做', reason: '归 R-020 第二片' },
  { modules: ['收入'], category: '还没做', reason: '归 R-065 后一片' },
  {
    modules: ['支出'],
    category: '已覆盖',
    reason: '财务五个动作；订单只拿 financeView',
  },
  { modules: ['开票'], category: '还没做', reason: '归 R-065 后一片' },
  {
    modules: ['到票'],
    category: '已覆盖',
    reason: '财务五个动作；字典只读，维护只 root',
  },
  {
    modules: ['工单'],
    category: '还没做',
    reason: '归 R-023；范围按 P-3 / P-5',
  },
  { modules: ['生产单'], category: '还没做', reason: '归 R-023 第一片' },
  {
    modules: ['报关单', '退税'],
    category: '取舍',
    reason: '出口管理不做，只留币种列',
  },
  { modules: ['领用单'], category: '取舍', reason: '并进内部领用出库，不单列' },
  {
    modules: ['请款单', '报销单'],
    category: '还没做',
    reason: '归 R-066；审批回调 R-017',
  },
  { modules: ['维保任务'], category: '还没做', reason: '复刻波 5，未开通' },
  {
    modules: ['报表中心'],
    category: '还没做',
    reason: '通用查询先做，不逐张复刻 66 张',
  },
] as const;

/** 清单 4.2 原表逐字抄下来的模块清单，分组与数量都按原文。 */
const CHECKLIST = {
  价格管控: ['采购价', '销售价'],
  基础资料: ['物品', '多级bom', '供应商', '客户', '设备', '模具'],
  业务单据: [
    '质检管理',
    '应收对账单',
    '应付对账单',
    '委外生产',
    '采购订单',
    '销售订单',
    '图纸管理',
    '文档管理',
    'MRP',
    '请购单',
    '目标管理',
    '报价单/报价计算器',
    '入库单',
    '出库单',
    '盘点单',
    '调拨单',
    '收入',
    '支出',
    '开票',
    '到票',
    '工单',
    '生产单',
    '报关单',
    '退税',
    '领用单',
    '请款单',
    '报销单',
    '维保任务',
  ],
  报表: ['报表中心'],
} as const;

/** R-077 验收 1：对照表覆盖清单 4.2 的每个模块，抽查行的归类与种子动作逐字对得上。 */
test('R-077 验收 1：对照表覆盖 4.2 的全部模块，抽查十行与种子授权一致', () => {
  const modules = CROSSWALK.flatMap((row) => [...row.modules]);
  for (const [group, expected] of Object.entries(CHECKLIST)) {
    expect(
      modules.filter((name) => expected.includes(name as never)).length,
      `R-077 验收 1：${group} 组的模块数不对`,
    ).toBe(expected.length);
    for (const name of expected) {
      expect(
        modules,
        `R-077 验收 1：清单 4.2 的「${name}」在对照表里缺行`,
      ).toContain(name);
    }
  }
  expect(modules.length, 'R-077 验收 1：对照表应覆盖 37 个模块').toBe(37);
  for (const row of CROSSWALK) {
    expect(row.category.length, 'R-077 验收 1：每行都要有归类').toBeGreaterThan(
      0,
    );
    expect(row.reason.length, 'R-077 验收 1：每行都要有理由').toBeGreaterThan(
      0,
    );
  }

  const facts = r077GrantFacts();
  // 抽查十行「必须有」：角色 / 资源 / 动作逐格钉，出处写到断言消息里。
  const present = [
    ['purchase', 'items', 'viewPurchasePrice', '采购价（查看）'],
    ['sales', 'items', 'viewSalesPrice', '销售价（查看）'],
    ['purchase', 'purchaseOrders', 'viewPrice', '采购价（查看）'],
    ['sales', 'salesOrders', 'viewPrice', '销售价（查看）'],
    ['purchase', 'items', 'view', '物品（新建/删除/修改/查看/导出）'],
    ['sales', 'items', 'view', '物品（新建/删除/修改/查看/导出）'],
    ['purchase', 'suppliers', 'create', '供应商（含导出）'],
    ['sales', 'customers', 'update', '客户（含导出、详细信息禁用）'],
    ['purchase', 'purchaseOrders', 'createReceipt', '采购订单（含附件）'],
    ['warehouse', 'purchaseOrders', 'receive', '采购订单（含附件）'],
    ['finance', 'purchaseOrders', 'financeView', '采购订单（含附件）'],
    ['sales', 'salesOrders', 'createIssue', '销售订单（含附件）'],
    ['warehouse', 'salesOrders', 'ship', '销售订单（含附件）'],
    ['warehouse', 'inventory', 'stockPost', '入库单'],
    ['finance', 'expenses', 'confirm', '支出'],
    ['finance', 'invoiceReceipts', 'void', '到票'],
  ] as const;
  for (const [role, resource, action, source] of present) {
    expect(
      r077Find(facts, role, resource, action),
      `R-077 验收 1：对照表「${source}」行要求 ${role} 对 ${resource} 有 ${action}`,
    ).toBeDefined();
  }
  // 抽查「必须没有」：这些行有意不照搬或还没做。
  const absent = [
    ['purchase', 'items', 'manage', '物品（manage 只 root）'],
    ['purchase', 'suppliers', 'delete', '供应商（删除取舍）'],
    ['sales', 'customers', 'delete', '客户（删除取舍）'],
    ['warehouse', 'purchaseOrders', 'view', '采购订单（仓管只拿窄读）'],
    ['warehouse', 'salesOrders', 'viewPrice', '销售订单（仓管不拿价格）'],
    ['warehouse', 'inventory', 'warehouseManage', '入库单（建仓只 root）'],
    ['finance', 'purchaseOrders', 'view', '支出（财务只拿 financeView）'],
    ['staff', 'fqc', 'handle', '质检管理（普通员工只提交）'],
  ] as const;
  for (const [role, resource, action, source] of absent) {
    expect(
      r077Find(facts, role, resource, action),
      `R-077 验收 1：对照表「${source}」行要求 ${role} 对 ${resource} 没有 ${action}`,
    ).toBeUndefined();
  }
  for (const role of businessPermissionSets.map((set) => set.key)) {
    for (const resource of ['boms', 'drawings', 'documents']) {
      expect(
        r077Find(facts, role, resource, 'view'),
        `R-077 验收 1：对照表「多级bom / 图纸管理、文档管理」行还没做，${role} 不该拿到 ${resource}.view`,
      ).toBeUndefined();
    }
  }
});

/** R-077 验收 2：价格四动作按角色隔列；仓管虽有库存价格只读，但没有任何 printPrice。 */
test('R-077 验收 2：价格四动作正向与反向，仓管不拿价格动作与 printPrice', () => {
  const facts = r077GrantFacts();
  const priced = [
    ['purchase', 'items', 'viewPurchasePrice', '采购价（查看）'],
    ['sales', 'items', 'viewSalesPrice', '销售价（查看）'],
    ['purchase', 'purchaseOrders', 'viewPrice', '采购价（查看）'],
    ['sales', 'salesOrders', 'viewPrice', '销售价（查看）'],
    ['warehouse', 'inventory', 'stockPriceView', '库存单据价格动作'],
  ] as const;
  for (const [role, resource, action, source] of priced) {
    expect(
      r077Find(facts, role, resource, action),
      `R-077 验收 2：对照表「${source}」行要求 ${role} 有 ${resource}.${action}`,
    ).toBeDefined();
  }
  const forbidden = [
    ['warehouse', 'items', 'viewPurchasePrice'],
    ['warehouse', 'items', 'viewSalesPrice'],
    ['warehouse', 'purchaseOrders', 'viewPrice'],
    ['warehouse', 'salesOrders', 'viewPrice'],
    ['purchase', 'items', 'viewSalesPrice'],
    ['sales', 'items', 'viewPurchasePrice'],
    ['purchase', 'salesOrders', 'viewPrice'],
    ['sales', 'purchaseOrders', 'viewPrice'],
  ] as const;
  for (const [role, resource, action] of forbidden) {
    expect(
      r077Find(facts, role, resource, action),
      `R-077 验收 2：价格隔列要求 ${role} 对 ${resource} 没有 ${action}`,
    ).toBeUndefined();
  }

  const printFacts = r077GrantFacts(docPrintPermissionSets);
  for (const resource of [
    'docPrintInternalIssue',
    'docPrintSalesIssue',
    'docPrintPurchaseReceipt',
  ]) {
    expect(
      r077Find(printFacts, 'warehouse', resource, 'print'),
      `R-077 验收 2：对照表价格行 / P-1，仓管应有 ${resource}.print`,
    ).toBeDefined();
    expect(
      r077Find(printFacts, 'warehouse', resource, 'printPrice'),
      `R-077 验收 2：对照表「采购价 / 销售价」行，仓管不该有 ${resource}.printPrice`,
    ).toBeUndefined();
  }
  expect(
    r077Find(printFacts, 'purchase', 'docPrintPurchaseReceipt', 'printPrice'),
    'R-077 验收 2：P-1 采购只在采购入库拿 printPrice',
  ).toBeDefined();
  expect(
    r077Find(printFacts, 'sales', 'docPrintSalesIssue', 'printPrice'),
    'R-077 验收 2：P-1 销售只在销售出库拿 printPrice',
  ).toBeDefined();
});

/** R-077 验收 3：仓管的动作清单只钉必须的八格与必须没有的几格，后面片加的授权不在此列。 */
test('R-077 验收 3：仓管拿仓库读与库存单据读写，订单只拿两个窄读', () => {
  const facts = r077GrantFacts();
  const required = [
    ['warehouse', 'inventory', 'warehouseView', '入库单'],
    ['warehouse', 'inventory', 'stockView', '入库单'],
    ['warehouse', 'inventory', 'stockWrite', '入库单 / 领用单'],
    ['warehouse', 'inventory', 'stockPost', '入库单 / 出库单'],
    ['warehouse', 'inventory', 'stockVoid', '入库单（删除用作废代替）'],
    ['warehouse', 'inventory', 'stockPriceView', '价格管控四动作'],
    ['warehouse', 'purchaseOrders', 'receive', '采购订单（含附件）'],
    ['warehouse', 'salesOrders', 'ship', '销售订单（含附件）'],
  ] as const;
  for (const [role, resource, action, source] of required) {
    expect(
      r077Find(facts, role, resource, action),
      `R-077 验收 3：对照表「${source}」行要求 ${role} 有 ${resource}.${action}`,
    ).toBeDefined();
  }
  const forbidden = [
    ['warehouse', 'inventory', 'warehouseManage', '入库单（建改仓库只 root）'],
    ['warehouse', 'purchaseOrders', 'view', '采购订单（只拿待收货窄读）'],
    ['warehouse', 'salesOrders', 'view', '销售订单（只拿待发货窄读）'],
    ['warehouse', 'purchaseOrders', 'viewPrice', '销售订单（仓管不拿价格）'],
    ['warehouse', 'salesOrders', 'viewPrice', '销售订单（仓管不拿价格）'],
    ['warehouse', 'salesOrders', 'financeView', '支出（财务范围）'],
  ] as const;
  for (const [role, resource, action, source] of forbidden) {
    expect(
      r077Find(facts, role, resource, action),
      `R-077 验收 3：对照表「${source}」行要求 ${role} 对 ${resource} 没有 ${action}`,
    ).toBeUndefined();
  }
  // 删除按取舍不照搬：仓管没有任何 delete 动作（后续片的动作名也不以 delete 开头）。
  for (const fact of facts.filter((entry) => entry.role === 'warehouse')) {
    expect(
      /delete/iu.test(fact.action),
      `R-077 验收 3：仓管不该有 delete 类动作，实际有 ${fact.resource}.${fact.action}`,
    ).toBe(false);
  }
});

/** R-077 验收 4：提交仅本人、部门主管只看工单表且限本部门及下级、其余默认全部、用户资源不授。 */
test('R-077 验收 4：记录范围按对照表收窄，业务角色没有用户资源动作', () => {
  const facts = r077GrantFacts();
  for (const role of ['quality_manager', 'quality_inspector', 'staff']) {
    for (const resource of ['fqcMessages', 'fqcScreenings']) {
      const fact = r077Find(facts, role, 'fqc', 'submit');
      expect(fact, `R-077 验收 4：${role} 应有 fqc.submit`).toBeDefined();
      expect(
        fact?.scopes?.[resource],
        `R-077 验收 4：记录范围表「recordsIOwn（仅本人）」行，${role} 的 ${resource} 应为 recordsIOwn`,
      ).toBe('recordsIOwn');
    }
    expect(
      Object.keys(r077Find(facts, role, 'fqc', 'submit')?.scopes ?? {}).sort(),
      `R-077 验收 4：提交只展开两张表`,
    ).toEqual(['fqcMessages', 'fqcScreenings']);
  }
  const view = r077Find(facts, 'dept_manager', 'fqc', 'view');
  expect(view, 'R-077 验收 4：部门主管应有 fqc.view').toBeDefined();
  expect(
    view?.scopes,
    'R-077 验收 4：记录范围表「org.myDepartmentsAndBelow」行，部门主管的查看只展开工单表',
  ).toEqual({ fqcTickets: 'org.myDepartmentsAndBelow' });
  expect(
    r077Find(facts, 'dept_manager', 'fqc', 'submit'),
    'R-077 验收 4：记录范围表，部门主管没有提交反馈',
  ).toBeUndefined();

  // 其余业务动作不带收窄的 policy，即框架默认 allRecords（记录范围表「allRecords」行）。
  const defaults = [
    ['purchase', 'purchaseOrders', 'view'],
    ['sales', 'salesOrders', 'view'],
    ['warehouse', 'inventory', 'stockWrite'],
    ['purchase', 'suppliers', 'view'],
    ['sales', 'customers', 'view'],
    ['finance', 'expenses', 'view'],
    ['finance', 'invoiceReceipts', 'view'],
  ] as const;
  for (const [role, resource, action] of defaults) {
    expect(
      r077Find(facts, role, resource, action)?.scopes,
      `R-077 验收 4：记录范围表「allRecords」行，${role} 的 ${resource}.${action} 不该带收窄范围`,
    ).toBeUndefined();
  }

  for (const entry of r077ResourceFacts()) {
    expect(
      entry.type,
      `R-077 验收 4：授权与暴露面，${entry.role} 不该拿到用户资源 ${entry.id}`,
    ).not.toBe('user');
  }
});

/** R-077 验收 5：补片未触发，已执行种子仍与 R-075 守门测试钉住的散列一致。 */
test('R-077 验收 5：基础种子散列与 R-075 守门测试一致，补片动作不先进原种子', () => {
  const guard = readFileSync(R075_GUARD, 'utf8');
  const pinned = guard.match(
    /'202611240001_seed_business_permission_sets\.ts':\s*'([0-9a-f]{64})'/u,
  );
  expect(
    pinned,
    'R-077 验收 5：R-075 守门测试里找不到基础种子的散列',
  ).not.toBeNull();
  const actual = createHash('sha256')
    .update(readFileSync(path.join(SEEDS_DIR, BASE_SEED)))
    .digest('hex');
  expect(
    actual,
    'R-077 验收 5：已执行种子被改，新增授权只能写新种子文件与升级命令',
  ).toBe(pinned![1]);

  const facts = r077GrantFacts();
  for (const [resource, action, patch] of [
    ['bizDict', 'manage', 'P-6'],
    ['imports', 'view', 'P-6'],
    ['drawings', 'download', 'P-5'],
    ['incomes', 'view', 'P-4'],
  ] as const) {
    for (const role of businessPermissionSets.map((set) => set.key)) {
      expect(
        r077Find(facts, role, resource, action),
        `R-077 验收 5：${patch} 未触发，${role} 不该在原种子拿到 ${resource}.${action}`,
      ).toBeUndefined();
    }
  }
});
/**
 * R-077 验收 2 的端点部分（没有价格动作的角色请求打印数据，响应里没有价格键）
 * 由已有的 tests/server/doc-print-authz.test.ts 守着；本文件只钉授权层的隔列结论，
 * 不为了重复它而造带邮箱的用户（测试夹具不允许个人信息）。
 */
