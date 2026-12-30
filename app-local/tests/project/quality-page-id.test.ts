import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAGES as KNOWLEDGE_PAGES } from '@nocobase/app-plugin-knowledge/shared/access';
import { describe, expect, it } from 'vitest';

import { FEEDBACK_PAGE_ID } from '../../client/pages/feedbacks/page-id.js';
import { businessPermissionSets } from '../../database/main/seeds/202611240001_seed_business_permission_sets.js';

import { ITEMS_PAGE_ID } from '../../client/pages/items/page-id.js';
import { PURCHASE_ORDERS_PAGE_ID } from '../../client/pages/purchase-orders/page-id.js';
import { SALES_ORDERS_PAGE_ID } from '../../client/pages/sales-orders/page-id.js';
import { SHIFTS_PAGE_ID } from '../../client/pages/shifts/page-id.js';

import { EMPLOYEES_PAGE_ID } from '../../client/pages/settings/employees/page-id.js';
import { PARTNERS_PAGE_ID as COMMAND_PARTNERS_PAGE_ID } from '../../cli/authz/upgrade-r014-page.js';
import {
  INBOUND_ORDERS_PAGE_ID as COMMAND_INBOUND_ORDERS_PAGE_ID,
  OUTBOUND_ORDERS_PAGE_ID as COMMAND_OUTBOUND_ORDERS_PAGE_ID,
  STOCK_PAGE_ID as COMMAND_STOCK_PAGE_ID,
  WAREHOUSES_PAGE_ID as COMMAND_WAREHOUSES_PAGE_ID,
} from '../../cli/authz/upgrade-r020-page.js';
import {
  INBOUND_ORDERS_PAGE_ID,
  OUTBOUND_ORDERS_PAGE_ID,
  STOCK_PAGE_ID,
} from '../../client/pages/stock-docs/page-id.js';
import { WAREHOUSES_PAGE_ID } from '../../client/pages/warehouses/page-id.js';
import { ITEMS_PAGE_ID as COMMAND_ITEMS_PAGE_ID } from '../../cli/authz/upgrade-r019-page.js';
import { craftBomCreateItemsPagePermissionSets } from '../../database/main/seeds/202612210001_seed_craft_bom_create_items_page_grants.js';
import {
  PURCHASE_ORDERS_PAGE_ID as COMMAND_PURCHASE_ORDERS_PAGE_ID,
  SALES_ORDERS_PAGE_ID as COMMAND_SALES_ORDERS_PAGE_ID,
} from '../../cli/authz/upgrade-r021-page.js';

const appRoot = path.resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '../..',
);

/** 读这个应用下的文件。 */
function read(...segments: string[]): string {
  return readFileSync(path.join(appRoot, ...segments), 'utf8');
}

/** 源码里 `{ type: 'page', id: '<id>' }` 形式的页面授权，取出 id。 */
function pageGrantIds(source: string): string[] {
  return [...source.matchAll(/type:\s*'page',\s*id:\s*'([^']+)'/gu)].map(
    (match) => match[1] as string,
  );
}

/**
 * 页面授权的 id 写了两处：seed 里给业务角色写页面授权时用的是它，页面自己的
 * 路由 `authz.resource.id` 也是它。两处对不上时运行期不报错 —— 角色拿着一个不
 * 存在的页面 id，页面就打不开；反过来路由改了 id，seed 写进去的授权就落不到那个
 * 页面上。所以用一个守门测试把两处钉在一起。
 *
 * R-002 之后 seed 多给质量主管、质量员各一条知识库页面授权：它的 id 来自知识库
 * 插件（`PAGES`），页面本身由插件的客户端路由登记（第二个切片接上）。R-026 再给
 * 三个角色（普通员工、质量主管、质量员）一条反馈单页的页面授权 `feedback`，页面
 * 本身在 R-026 的页面切片里登记；路由接上之前这里只钉 seed 一侧，页面切片补
 * `client/routes.ts` 的断言。质量页的路由仍在本应用的 `client/routes.ts` 里。
 *
 * 改 id 属于需要迁移存量授权的变化，不能只改一边（见 app-local/AGENTS.md 的
 * 「Pages and routes」）。
 */
describe('R-013 质量页的授权 id', () => {
  it('names the same page in the role seed and in the route the page authorization protects', () => {
    const seedPageIds = pageGrantIds(
      read(
        'database',
        'main',
        'seeds',
        '202611240001_seed_business_permission_sets.ts',
      ),
    );
    // 质量页一条（R-013），知识库页一条（R-002），反馈单页一条（R-026），客户与供应商页一条字面量（R-014；
    // 销售与采购各引用它一次，下面按解析后的结构数人头），物料与库存五页各一条（R-019 物料、R-020 四页），
    // 采购订单页、销售订单页各一条（R-021 / R-022）。
    expect(
      seedPageIds.sort(),
      'seed 里的页面授权应当有质量页、知识库页、反馈单页、客户与供应商页、物料与库存五页、采购订单页与销售订单页',
    ).toEqual([
      'feedback',
      'inboundOrders',
      'items',
      'knowledge',
      'outboundOrders',
      'partners',
      'purchaseOrders',
      'quality',
      'salesOrders',
      'stock',
      'warehouses',
    ]);

    const routePageIds = pageGrantIds(read('client', 'routes.ts'));
    expect(
      routePageIds,
      'client/routes.ts 里质量页路由的 authz.resource.id 不是 seed 写的 quality',
    ).toContain('quality');

    // 反馈单页的 id 由共享常量给出：常量写成别的值、或路由没用这个常量，角色拿到的
    // 页面授权就落不到这一页上。期望值写死在这里，改常量不会跟着改，断言不会空转。
    expect(FEEDBACK_PAGE_ID, '反馈单页的 id 不是 seed 写的 feedback').toBe(
      'feedback',
    );
    expect(
      read('client', 'routes.ts'),
      '反馈单路由没有用共享的页面 id 常量',
    ).toContain('id: FEEDBACK_PAGE_ID');
    expect(seedPageIds).toContain(FEEDBACK_PAGE_ID);

    // 知识库的页面 id 由插件定：写成别的值时角色编辑器里勾不上那一页。
    expect(
      KNOWLEDGE_PAGES,
      '知识库插件登记的页面 id 与 seed 写的不一致',
    ).toContain('knowledge');
  });
});

describe('R-011 员工页的授权 id', () => {
  it('uses the shared page id in the route and grants it to no business role by default', () => {
    const routes = read('client', 'pages', 'settings', 'routes.ts');
    expect(routes).toContain(`id: EMPLOYEES_PAGE_ID`);
    expect(EMPLOYEES_PAGE_ID).toBe('employees');

    // 读 seed 导出的授权结构，不对源码做字面串匹配 —— 换个引号或引用常量都不影响这里。
    const pageGrants = businessPermissionSets.flatMap((set) =>
      set.grants
        .filter((grant) => grant.resource.type === 'page')
        .map((grant) => ({ role: set.key, id: grant.resource.id })),
    );
    // 先钉住解析本身：其它四个页面授权必须被解析出来，否则下面的反向断言是空的。
    expect(new Set(pageGrants.map(({ id }) => id))).toEqual(
      new Set([
        'quality',
        'feedback',
        'knowledge',
        'partners',
        'stock',
        'inboundOrders',
        'outboundOrders',
        'warehouses',
        'items',
        'purchaseOrders',
        'salesOrders',
      ]),
    );
    expect(
      pageGrants.map(({ id }) => id),
      '员工页默认只有 root 能进：业务角色的 seed 不能给它授权',
    ).not.toContain(EMPLOYEES_PAGE_ID);
  });
});

describe('R-014 / R-025 页面片的授权 id', () => {
  it('已执行的种子给旧往来单位页的授权仍钉在历史 id 上，路由已下线', () => {
    expect(COMMAND_PARTNERS_PAGE_ID).toBe('partners');
    const routes = read('client', 'routes.ts');
    // #549 起旧地址有一条显式路由渲染 NotFound（不交给通配路由跳首页）：
    // 它不带页面授权；带页面授权的旧页面路由必须已经删除。
    expect(routes, '旧地址应只剩渲染 NotFound 的显式路由').toContain("name: 'retiredPartners'");
    expect(routes).toMatch(/name: 'retiredPartners',[\s\S]{0,200}?path: '\/partners'/u);
    expect(routes, '旧页面路由（带页面授权的那一条）应当已经删除').not.toMatch(
      /authz:\s*\{[^}]*\}[\s\S]{0,400}?path: '\/partners'/u,
    );
    const holders = businessPermissionSets.flatMap((set) =>
      set.grants
        .filter((grant) => grant.resource.type === 'page')
        .filter((grant) => grant.resource.id === COMMAND_PARTNERS_PAGE_ID)
        .map(() => set.key),
    );
    expect(holders.sort()).toEqual(['purchase', 'sales']);
  });

  it('班次定义页：路由用共享的 id，默认只给 root，业务角色的 seed 一份都不给', () => {
    expect(SHIFTS_PAGE_ID).toBe('shifts');
    expect(read('client', 'routes.ts')).toContain('id: SHIFTS_PAGE_ID');
    const pageGrants = businessPermissionSets.flatMap((set) =>
      set.grants
        .filter((grant) => grant.resource.type === 'page')
        .map((grant) => ({ role: set.key, id: grant.resource.id })),
    );
    expect(
      pageGrants.map(({ id }) => id),
      '班次页默认只有 root 能进：业务角色的 seed 不能给它授权',
    ).not.toContain(SHIFTS_PAGE_ID);
  });
});

describe('R-020 页面片的授权 id', () => {
  const routes = read('client', 'routes.ts');
  const holdersOf = (id: string): string[] =>
    businessPermissionSets
      .flatMap((set) =>
        set.grants
          .filter((grant) => grant.resource.type === 'page')
          .filter((grant) => grant.resource.id === id)
          .map(() => set.key),
      )
      .sort();

  it('四页的路由、seed、升级命令是同一组 id', () => {
    expect(STOCK_PAGE_ID).toBe('stock');
    expect(INBOUND_ORDERS_PAGE_ID).toBe('inboundOrders');
    expect(OUTBOUND_ORDERS_PAGE_ID).toBe('outboundOrders');
    expect(WAREHOUSES_PAGE_ID).toBe('warehouses');
    expect(COMMAND_STOCK_PAGE_ID).toBe(STOCK_PAGE_ID);
    expect(COMMAND_INBOUND_ORDERS_PAGE_ID).toBe(INBOUND_ORDERS_PAGE_ID);
    expect(COMMAND_OUTBOUND_ORDERS_PAGE_ID).toBe(OUTBOUND_ORDERS_PAGE_ID);
    expect(COMMAND_WAREHOUSES_PAGE_ID).toBe(WAREHOUSES_PAGE_ID);
    expect(routes).toContain('id: STOCK_PAGE_ID');
    expect(routes).toContain('id: INBOUND_ORDERS_PAGE_ID');
    expect(routes).toContain('id: OUTBOUND_ORDERS_PAGE_ID');
    expect(routes).toContain('id: WAREHOUSES_PAGE_ID');
  });

  it('库存查询、入库单、出库单只给仓管；仓库页给仓管、采购、销售', () => {
    expect(holdersOf(STOCK_PAGE_ID)).toEqual(['warehouse']);
    expect(holdersOf(INBOUND_ORDERS_PAGE_ID)).toEqual(['warehouse']);
    expect(holdersOf(OUTBOUND_ORDERS_PAGE_ID)).toEqual(['warehouse']);
    expect(holdersOf(WAREHOUSES_PAGE_ID)).toEqual([
      'purchase',
      'sales',
      'warehouse',
    ]);
  });
});

describe('R-019 页面片的授权 id', () => {
  it('物料页：路由、seed、升级命令三处是同一个 id，销售、采购与工艺（小修片 B 补）', () => {
    expect(ITEMS_PAGE_ID).toBe('items');
    expect(COMMAND_ITEMS_PAGE_ID, '升级命令里的页面 id 与页面不是同一个').toBe(
      ITEMS_PAGE_ID,
    );
    const routes = read('client', 'routes.ts');
    expect(routes, '路由没有用共享的页面 id 常量').toContain(
      'id: ITEMS_PAGE_ID',
    );
    const pageHolders = [...businessPermissionSets, ...craftBomCreateItemsPagePermissionSets];
    const holders = pageHolders.flatMap((set) =>
      set.grants
        .filter((grant) => grant.resource.type === 'page')
        .filter((grant) => grant.resource.id === ITEMS_PAGE_ID)
        .map(() => set.key),
    );
    expect(holders.sort()).toEqual(['craft', 'purchase', 'sales']);
    // 写只给 root：没有任何业务角色拿 items.manage（仓管连 items.view 都没有）。
    const writers = pageHolders.flatMap((set) =>
      set.grants
        .filter(
          (grant) =>
            grant.resource.type === 'composite' &&
            grant.resource.id === 'items',
        )
        .filter((grant) =>
          grant.actions.some((entry) => entry.action === 'manage'),
        )
        .map(() => set.key),
    );
    expect(writers).toEqual([]);
  });
});

describe('R-021 / R-022 页面片的授权 id', () => {
  it('采购订单、销售订单：路由、seed、升级命令三处是同一个 id，采购只进采购订单、销售只进销售订单', () => {
    expect(PURCHASE_ORDERS_PAGE_ID).toBe('purchaseOrders');
    expect(SALES_ORDERS_PAGE_ID).toBe('salesOrders');
    expect(
      COMMAND_PURCHASE_ORDERS_PAGE_ID,
      '升级命令里的采购订单页 id 与页面不是同一个',
    ).toBe(PURCHASE_ORDERS_PAGE_ID);
    expect(
      COMMAND_SALES_ORDERS_PAGE_ID,
      '升级命令里的销售订单页 id 与页面不是同一个',
    ).toBe(SALES_ORDERS_PAGE_ID);
    const routes = read('client', 'routes.ts');
    expect(routes, '采购订单路由没有用共享的页面 id 常量').toContain(
      'id: PURCHASE_ORDERS_PAGE_ID',
    );
    expect(routes, '销售订单路由没有用共享的页面 id 常量').toContain(
      'id: SALES_ORDERS_PAGE_ID',
    );
    const holders = businessPermissionSets.flatMap((set) =>
      set.grants
        .filter((grant) => grant.resource.type === 'page')
        .filter((grant) => grant.resource.id === PURCHASE_ORDERS_PAGE_ID)
        .map(() => set.key),
    );
    expect(holders.sort()).toEqual(['purchase']);
    const salesHolders = businessPermissionSets.flatMap((set) =>
      set.grants
        .filter((grant) => grant.resource.type === 'page')
        .filter((grant) => grant.resource.id === SALES_ORDERS_PAGE_ID)
        .map(() => set.key),
    );
    expect(salesHolders.sort()).toEqual(['sales']);
  });
});
