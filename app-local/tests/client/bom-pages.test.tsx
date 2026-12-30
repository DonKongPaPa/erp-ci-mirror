import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import { apiClientToken } from '@nocobase/app-client';
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import BomDetailPage from '../../client/pages/boms/detail.js';
import BomEditPage from '../../client/pages/boms/edit.js';
import BomsPage from '../../client/pages/boms/index.js';
import BomNewPage from '../../client/pages/boms/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-019 波 2 的 BOM 页面：真实 hook 与路由容器，只把 HTTP 换成夹具；数据一律编造。
 * 服务端已经裁过成本列 —— 页面对没有价格键的 totals 不能画空的金额列。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-28T08:00:00.000Z';
const notFound = () => new Response(null, { status: 404 });
const page = (...items: unknown[]) => ({ items, total: items.length, page: 1, pageSize: 20 });
const L = enUS.boms;

/** RS-ITM-023：只把 CSV 下载函数换成替身，toCsv 保持真实，才能断言导出的列与文件名。 */
const csv = vi.hoisted(() => ({
  download: vi.fn<(filename: string, content: string) => void>(),
}));
vi.mock('../../client/components/erp/list-import-export-csv.js', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../client/components/erp/list-import-export-csv.js')
    >();
  return { ...actual, downloadCsv: csv.download };
});

/** CSV 首行是列标签；末尾有 CRLF，trimEnd 后按行拆开就是表头 + 数据行。 */
function csvParts(content: string): { labels: string[]; rows: string[] } {
  const [labels, ...rows] = content.replace(/^\uFEFF/u, '').trimEnd().split('\r\n');
  return { labels: labels.split(','), rows };
}

type Raw = Record<string, unknown>;

const PRODUCT = {
  id: 'p1', code: 'P001', name: 'Sample Product', spec: null,
  itemType: 'product', categoryCode: null, unitCode: 'PCS', status: 'active',
};
const STEEL = {
  id: 'i1', code: 'M001', name: 'Sample Steel', spec: null,
  itemType: 'material', categoryCode: null, unitCode: 'KG', status: 'active',
};
const BOLT = {
  id: 'i2', code: 'M002', name: 'Sample Bolt', spec: null,
  itemType: 'material', categoryCode: null, unitCode: 'PCS', status: 'active',
};
const ITEM_SUMMARY = (item: Raw) => ({
  id: item.id, code: item.code, name: item.name, spec: item.spec,
  unitCode: item.unitCode, brand: null, manufacturerModel: null,
});

function bomLine(overrides: Raw = {}): Raw {
  return {
    id: 'l1', lineNo: 1, itemId: STEEL.id, qty: 2, lossRate: 0.1,
    childBomId: null, note: null, item: ITEM_SUMMARY(STEEL), ...overrides,
  };
}

const OPERATION = { id: 'op-1', code: 'OP-01', name: 'Turning' };
const WORK_CENTER = { id: 'wc-1', code: 'WC-01', name: 'Lathe cell' };
const OWNER = { userId: 'u-1', name: 'Zhang San' };

function bomOperation(overrides: Raw = {}): Raw {
  return {
    id: 'bop-1', stepNo: 1, operationId: OPERATION.id,
    operationCode: OPERATION.code, name: OPERATION.name,
    unitWorkload: 1.5, workCenterId: WORK_CENTER.id,
    workCenter: { ...WORK_CENTER }, owner: { userId: OWNER.userId, name: OWNER.name },
    unitPrice: 12.5, note: 'Snapshot note', sourceKey: 'SRC-A', files: [],
    ...overrides,
  };
}

function rawBom(overrides: Raw = {}): Raw {
  return {
    id: 'b1', docNo: 'BOM-20261128-0001', version: 'A',
    product: { id: PRODUCT.id, code: PRODUCT.code, name: PRODUCT.name, spec: null, unitCode: PRODUCT.unitCode },
    isDefault: true, effectiveFrom: '2026-01-01', effectiveTo: null,
    dailyOutput: null, status: 'active', remark: '', createdAt: NOW, updatedAt: NOW,
    lines: [bomLine()], operations: [bomOperation()], files: [], ...overrides,
  };
}
const listRow = (overrides: Raw = {}): Raw => {
  const { lines: _lines, operations: _operations, files: _files, ...rest } = rawBom(overrides);
  return rest;
};

function explodeResult(overrides: Raw = {}): Raw {
  return {
    productId: PRODUCT.id, asOf: '2026-06-01', levels: 1,
    root: {
      bomId: 'b1', docNo: 'BOM-20261128-0001', version: 'A', productId: PRODUCT.id,
      isDefault: true, effectiveFrom: '2026-01-01', effectiveTo: null,
    },
    nodes: [
      {
        nodeId: 'n1', parentNodeId: null, bomId: 'b1', docNo: 'BOM-20261128-0001',
        version: 'A', itemId: STEEL.id, item: ITEM_SUMMARY(STEEL),
        qtyPerUnit: 2, lossRate: 0.1, effectiveQty: 2.2, depth: 1,
      },
    ],
    totals: [
      { itemId: STEEL.id, code: STEEL.code, name: STEEL.name, unitCode: STEEL.unitCode, qty: 2.2 },
    ],
    cycles: [],
    ...overrides,
  };
}

const grant = (id: string, actions: string[]) => ({ resource: { type: 'composite', id }, actions });
/** 管理员：页面全动作。 */
const admin: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
/** 工艺：BOM 可读、可展开、可新建（小修片 B 的 boms.create），不能改/作废；加物料 view 供下拉。 */
const craft: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('boms', ['view', 'explode', 'create']), grant('items', ['view'])],
};
/** 没有任何 BOM 动作：列表与详情都不该出现导出入口。 */
const nobody: AuthorizationSnapshot = { unrestricted: false, permissions: [] };
/** 计划经理：与工艺同样的读权限，没有新建。 */
const planning: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [grant('boms', ['view', 'explode']), grant('items', ['view'])],
};

let permissions: AuthorizationSnapshot;
let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;
const answer = (call: ApiCall): unknown => {
  const handler = handlers[`${call.method} ${call.path}`];
  return handler ? handler(call) : notFound();
};
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

function LocationProbe(): ReactElement {
  const location = useLocation();
  return <span data-testid='location'>{location.pathname}</span>;
}

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/boms' element={<BomsPage />}>
          <Route path='new' element={<BomNewPage />} />
          <Route path=':bomId' element={<BomDetailPage />}>
            <Route path='edit' element={<BomEditPage />} />
          </Route>
        </Route>
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi(api),
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession });
        app.container.singleton(
          authorizationClientToken,
          (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

const calls = (method: string, path: string): ApiCall[] =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === method && call.path === path);

async function choose(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  option: string,
): Promise<void> {
  await user.click(await screen.findByRole('combobox', { name }, WAIT));
  await user.click(await screen.findByRole('option', { name: option }, WAIT));
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  csv.download.mockClear();
  handlers = {
    'GET items': () => page(PRODUCT, STEEL, BOLT),
    'GET boms': () => page(listRow()),
    'GET boms/b1': () => rawBom(),
    'GET boms/explode': () => explodeResult(),
    'GET operations': () => page(OPERATION),
    'GET work-centers': () => page(WORK_CENTER),
  };
});

describe('R-019 波 2 BOM 页面', () => {
  it('工序负责人下拉先输入再搜索，并从单据行回显已选的姓名', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET person-options': (call) => {
        const q = String(call.query?.q ?? '').toLowerCase();
        const items = q === ''
          ? []
          : [{ userId: 'u-1', name: 'Zhang San', departmentId: null, departmentName: null }];
        return { items, total: items.length, page: 1, pageSize: 20 };
      },
    };
    await renderAt('/boms/b1/edit', admin);
    const combo = await screen.findByRole('combobox', { name: 'Owner 1' }, WAIT);
    // 回显来自单据行的 owner 摘要，不靠选项端点。
    expect(combo).toHaveTextContent('Zhang San');
    const personCalls = (): { query?: Record<string, unknown> }[] =>
      api.mock.calls
        .map(([call]) => call as ApiCall)
        .filter((call) => call.path === 'person-options');
    expect(personCalls()).toHaveLength(0);
    await user.click(combo);
    await user.type(
      await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
      'Zhang',
    );
    await waitFor(() => expect(personCalls().at(-1)?.query?.q).toBe('Zhang'), WAIT);
  });

  it('RS-ITM-023：列表有导入入口与导出，导入跳到系统设置并预选 BOM', async () => {
    const user = userEvent.setup();
    await renderAt('/boms', admin);
    expect(await screen.findByRole('button', { name: enUS.erp.listImport }, WAIT))
      .toBeVisible();
    expect(screen.getByRole('button', { name: enUS.erp.listExport })).toBeVisible();
    await user.click(screen.getByRole('button', { name: enUS.erp.listImport }));
    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent('/settings/imports'),
      WAIT,
    );
  });

  it('RS-ITM-023：没有导入页授权的会话看不到导入，但仍能导出', async () => {
    await renderAt('/boms', craft);
    expect(await screen.findByText('BOM-20261128-0001', {}, WAIT)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: enUS.erp.listImport }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: enUS.erp.listExport })).toBeVisible();
  });

  it('RS-ITM-023：详情复制生成新 BOM 并落到新单详情', async () => {
    const user = userEvent.setup();
    const copied = rawBom({
      id: 'b2',
      docNo: 'BOM-20261128-0002',
      version: 'A-copy',
      isDefault: false,
    });
    handlers = {
      ...handlers,
      'POST boms/b1/copy': () => copied,
      'GET boms/b2': () => copied,
    };
    await renderAt('/boms/b1', admin);
    await user.click(
      await screen.findByRole('button', { name: L.actions.copy }, WAIT),
    );
    await waitFor(
      () => expect(calls('POST', 'boms/b1/copy')).toHaveLength(1),
      WAIT,
    );
    expect(await screen.findByText('BOM-20261128-0002', {}, WAIT)).toBeVisible();
    expect(screen.getByTestId('location')).toHaveTextContent('/boms/b2');
  });

  it('RS-ITM-023：没有 boms.create 的会话看不到复制按钮', async () => {
    await renderAt('/boms/b1', planning);
    expect(await screen.findByText('BOM-20261128-0001', {}, WAIT)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: L.actions.copy }),
    ).not.toBeInTheDocument();
  });

  it('RS-ITM-023：详情导出当前这一张 BOM，文件名与列跟列表一致', async () => {
    const user = userEvent.setup();
    await renderAt('/boms/b1', admin);
    expect(await screen.findByText('BOM-20261128-0001', {}, WAIT)).toBeVisible();
    // 详情是盖在列表上的子路由，列表的导出按钮还在 DOM 里；只点详情这一层的。
    const layer = document.querySelector<HTMLElement>(
      '[data-slot="route-child-page"]',
    )!;
    await user.click(
      await within(layer).findByRole('button', { name: enUS.erp.listExport }, WAIT),
    );
    await waitFor(() => expect(csv.download).toHaveBeenCalledTimes(1), WAIT);
    const [filename, content] = csv.download.mock.calls[0]!;
    // 列表的命名规则是 `<种类>.csv`，详情复用同一个文件名。
    expect(filename).toBe('boms.csv');
    const { labels, rows } = csvParts(content);
    // 列与列表导出逐列一致（列表导出列见 boms/index.tsx 的 exportColumns）。
    expect(labels).toEqual([
      L.columns.docNo,
      L.fields.version,
      L.fields.product,
      L.fields.effectiveFrom,
      L.fields.effectiveTo,
      L.fields.dailyOutput,
      L.fields.group,
      enUS.erp.fields.status,
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('BOM-20261128-0001');
  });

  it('RS-ITM-023：没有 boms.view 的会话在详情看不到导出', async () => {
    await renderAt('/boms/b1', nobody);
    // 页面壳照常渲染，只是没有导出入口、也不去读这张 BOM。
    expect(await screen.findByText(L.detailTitle, {}, WAIT)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: enUS.erp.listExport }),
    ).not.toBeInTheDocument();
    expect(calls('GET', 'boms/b1')).toEqual([]);
  });

  it('列表按成品与状态筛选，只发端点支持的查询参数', async () => {
    const user = userEvent.setup();
    await renderAt('/boms', admin);

    expect(await screen.findByText('BOM-20261128-0001', {}, WAIT)).toBeVisible();
    expect(calls('GET', 'boms').at(-1)?.query).toEqual({ page: '1', pageSize: '20' });

    await user.click(
      await screen.findByRole('button', { name: enUS.erp.list.filters }, WAIT),
    );
    await choose(user, L.filters.product, `${PRODUCT.code} ${PRODUCT.name}`);
    await waitFor(
      () => expect(calls('GET', 'boms').at(-1)?.query?.productId).toBe(PRODUCT.id),
      WAIT,
    );

    await choose(user, L.filters.status, L.status.inactive);
    await waitFor(
      () =>
        expect(calls('GET', 'boms').at(-1)?.query).toEqual({
          productId: PRODUCT.id,
          status: 'inactive',
          page: '1',
          pageSize: '20',
        }),
      WAIT,
    );
  });

  it('新建提交体只有手填字段，docNo 与状态由服务端决定', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'POST boms': (call) => {
        stored.created = call.json;
        return rawBom({ id: 'b9', docNo: 'BOM-20261128-0002', ...(call.json as Raw) });
      },
      'GET boms/b9': () => rawBom({ id: 'b9', docNo: 'BOM-20261128-0002' }),
    };
    await renderAt('/boms/new', admin);

    await choose(user, L.fields.product, `${PRODUCT.code} ${PRODUCT.name}`);
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.version }, WAIT),
      'A',
    );
    const effectiveFrom = await screen.findByLabelText(
      L.fields.effectiveFrom, {}, WAIT,
    );
    expect(effectiveFrom).toHaveAttribute('type', 'text');
    expect(
      screen.getByRole('textbox', { name: L.fields.effectiveFrom }),
    ).toBeVisible();
    fireEvent.change(effectiveFrom, { target: { value: '2026-01-01' } });
    const effectiveTo = await screen.findByLabelText(
      L.fields.effectiveTo, {}, WAIT,
    );
    expect(effectiveTo).toHaveAttribute('type', 'text');
    fireEvent.change(effectiveTo, { target: { value: '2026-12-31' } });
    await user.click(
      await screen.findByRole('button', { name: L.actions.addLine }, WAIT),
    );
    await choose(
      user,
      L.fields.itemInLine.replace('{{row}}', '1'),
      `${STEEL.code} ${STEEL.name}`,
    );
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.qtyInLine.replace('{{row}}', '1') }, WAIT),
      '2',
    );
    await user.click(await screen.findByRole('button', { name: L.actions.save }, WAIT));

    await waitFor(() => expect(stored.created).toBeDefined(), WAIT);
    expect(stored.created).toEqual({
      version: 'A',
      productId: PRODUCT.id,
      effectiveFrom: '2026-01-01',
      effectiveTo: '2026-12-31',
      // RS-ITM-024：未选分组也显式提交 null，让编辑能清空分组。
      groupCode: null,
      lines: [{ itemId: STEEL.id, qty: 2, lossRate: 0, note: null }],
      operations: [],
    });
    for (const key of ['docNo', 'status', 'id', 'createdAt', 'createdById'])
      expect(stored.created, `${key} 不该由页面提交`).not.toHaveProperty(key);
    expect(await screen.findByText('BOM-20261128-0002', {}, WAIT)).toBeVisible();
    expect(screen.getByTestId('location')).toHaveTextContent('/boms/b9');
  });

  it('新建撞上生效区间时显示服务端翻好的工艺文案', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'POST boms': () => Response.json({
        error: {
          reason: 'BOM_EFFECTIVE_OVERLAP',
          message: 'BOM rule violated: effective-overlap',
          localizedMessage: {
            locale: 'zh-CN',
            message: '生效日期与版本 V1（2026-11-01 至 2026-11-30）重叠：同一成品同一天只能有一版生效。',
          },
        },
      }, { status: 422 }),
    };
    await renderAt('/boms/new', admin);

    await choose(user, L.fields.product, `${PRODUCT.code} ${PRODUCT.name}`);
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.version }, WAIT),
      'A',
    );
    fireEvent.change(
      await screen.findByLabelText(L.fields.effectiveFrom, {}, WAIT),
      { target: { value: '2026-11-01' } },
    );
    await user.click(
      await screen.findByRole('button', { name: L.actions.addLine }, WAIT),
    );
    await choose(
      user,
      L.fields.itemInLine.replace('{{row}}', '1'),
      `${STEEL.code} ${STEEL.name}`,
    );
    await user.type(
      await screen.findByRole('textbox', { name: L.fields.qtyInLine.replace('{{row}}', '1') }, WAIT),
      '2',
    );
    await user.click(await screen.findByRole('button', { name: L.actions.save }, WAIT));

    expect(await screen.findByRole('alert', WAIT)).toHaveTextContent(
      '生效日期与版本 V1（2026-11-01 至 2026-11-30）重叠',
    );
  });

  it('uses shared number fields for daily output, line quantity and loss rate', async () => {
    const user = userEvent.setup();
    await renderAt('/boms/new', admin);
    const dailyOutput = () => screen.getByRole('textbox', { name: L.fields.dailyOutput });
    await screen.findByRole('textbox', { name: L.fields.dailyOutput }, WAIT);
    expect(dailyOutput()).toHaveAttribute('inputmode', 'decimal');
    fireEvent.change(dailyOutput(), { target: { value: '-2' } });
    expect(dailyOutput()).toHaveValue('2');
    fireEvent.change(dailyOutput(), { target: { value: '1.23456' } });
    expect(dailyOutput()).toHaveValue('1.2345');
    fireEvent.keyDown(dailyOutput(), { key: 'ArrowUp' });
    expect(dailyOutput()).toHaveValue('2.2345');

    await user.click(
      await screen.findByRole('button', { name: L.actions.addLine }, WAIT),
    );
    await choose(
      user,
      L.fields.itemInLine.replace('{{row}}', '1'),
      `${STEEL.code} ${STEEL.name}`,
    );
    const qtyName = L.fields.qtyInLine.replace('{{row}}', '1');
    const qty = () => screen.getByRole('textbox', { name: qtyName });
    await screen.findByRole('textbox', { name: qtyName }, WAIT);
    fireEvent.change(qty(), { target: { value: '-1' } });
    expect(qty()).toHaveValue('1');
    const lossRateName = L.fields.lossRateInLine.replace('{{row}}', '1');
    const lossRate = async () =>
      screen.findByRole('textbox', { name: lossRateName }, WAIT);
    expect(
      await within((await lossRate()).closest('[data-slot=input-group]')!).findByText('%'),
    ).toBeInTheDocument();
    fireEvent.change(await lossRate(), { target: { value: '1.1234567' } });
    expect(await lossRate()).toHaveValue('1.123456');

  });
  it('BOM 生效起止是日期输入；起始日为空时保存保持禁用', async () => {
    await renderAt('/boms/new', admin);
    const from = await screen.findByLabelText(L.fields.effectiveFrom, {}, WAIT);
    const to = await screen.findByLabelText(L.fields.effectiveTo, {}, WAIT);
    expect(from).toHaveAttribute('type', 'text');
    expect(to).toHaveAttribute('type', 'text');
    fireEvent.change(from, { target: { value: '' } });
    expect(await screen.findByRole('button', { name: L.actions.save }, WAIT))
      .toBeDisabled();
  });

  it('编辑提交 PATCH，带整单替换的行', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'PATCH boms/b1': (call) => {
        stored.updated = call.json;
        return rawBom(call.json as Raw);
      },
    };
    await renderAt('/boms/b1/edit', admin);

    const version = await screen.findByRole('textbox', { name: L.fields.version }, WAIT);
    await user.clear(version);
    await user.type(version, 'B');
    const qty = await screen.findByRole('textbox', { name: L.fields.qtyInLine.replace('{{row}}', '1') }, WAIT);
    await user.clear(qty);
    await user.type(qty, '3');
    await user.click(await screen.findByRole('button', { name: L.actions.save }, WAIT));

    await waitFor(() => expect(stored.updated).toBeDefined(), WAIT);
    expect(stored.updated.version).toBe('B');
    expect(stored.updated.lines).toEqual([
      { itemId: STEEL.id, qty: 3, lossRate: 0.1, note: null },
    ]);
    expect(stored.updated).not.toHaveProperty('productId');
    expect(stored.updated).not.toHaveProperty('status');
  });

  it('编辑页的工序区能加一行、选工序与工作中心、填加工单价并保存', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'PATCH boms/b1': (call) => {
        stored.updated = call.json;
        return rawBom(call.json as Raw);
      },
    };
    await renderAt('/boms/b1/edit', admin);

    expect(await screen.findByText(L.sections.operations, {}, WAIT)).toBeVisible();
    // 已保存的工序回填：编号与名称是快照，不重新去目录里查。
    expect(
      await screen.findByRole('textbox', {
        name: L.fields.operationCodeInRow.replace('{{row}}', '1'),
      }, WAIT),
    ).toHaveValue('OP-01');

    await user.click(
      await screen.findByRole('button', { name: L.actions.addOperation }, WAIT),
    );
    await choose(
      user,
      L.fields.operationInRow.replace('{{row}}', '2'),
      `${OPERATION.code} ${OPERATION.name}`,
    );
    await choose(
      user,
      L.fields.workCenterInRow.replace('{{row}}', '2'),
      `${WORK_CENTER.code} ${WORK_CENTER.name}`,
    );
    const price = await screen.findByRole('textbox', {
      name: L.fields.unitPriceInRow.replace('{{row}}', '2'),
    }, WAIT);
    const stepNo = await screen.findByRole('textbox', {
      name: L.fields.stepNoInRow.replace('{{row}}', '2'),
    }, WAIT);
    const save = await screen.findByRole('button', { name: L.actions.save }, WAIT);
    // 顺序号留空时保存禁用；填回后恢复。
    await user.clear(stepNo);
    await waitFor(() => expect(save).toBeDisabled(), WAIT);
    await user.type(stepNo, '2');
    await waitFor(() => expect(save).toBeEnabled(), WAIT);
    await user.clear(price);
    await user.type(price, '99');
    await waitFor(() => expect(save).toBeEnabled(), WAIT);
    await user.click(save);

    await waitFor(() => expect(stored.updated).toBeDefined(), WAIT);
    const operations = (stored.updated as Raw).operations as Raw[];
    expect(operations).toHaveLength(2);
    expect(operations[1]).toMatchObject({
      stepNo: 2,
      operationId: OPERATION.id,
      operationCode: OPERATION.code,
      name: OPERATION.name,
      workCenterId: WORK_CENTER.id,
      unitPrice: 99,
    });
    // 已保存那行的来源键随表单原样带回，保持导入稳定键。
    expect(operations[0]).toMatchObject({ sourceKey: 'SRC-A' });
  });

  it('详情按 stepNo 显示工序快照、工作中心与负责人名称', async () => {
    await renderAt('/boms/b1', admin);
    expect(await screen.findByText(L.sections.operations, {}, WAIT)).toBeVisible();
    expect(await screen.findByText('OP-01', {}, WAIT)).toBeVisible();
    expect(screen.getByText(WORK_CENTER.name)).toBeVisible();
    expect(screen.getByText(OWNER.name)).toBeVisible();
    expect(screen.getByText(/12\.50/u)).toBeVisible();
  });

  it('配件行基准采购价：持有 items.viewPurchasePrice 时显示', async () => {
    handlers = {
      ...handlers,
      'GET boms/b1': () => rawBom({
        operations: [],
        lines: [bomLine({
          item: { ...ITEM_SUMMARY(STEEL), basePurchasePrice: 12.5 },
        })],
      }),
    };
    await renderAt('/boms/b1', admin);
    expect(await screen.findByText(L.fields.basePurchasePrice, {}, WAIT)).toBeVisible();
    expect(screen.getByText(/12\.50/u)).toBeVisible();
  });

  it('配件行基准采购价：craft 没有该动作时不画列', async () => {
    handlers = {
      ...handlers,
      'GET boms/b1': () => rawBom({
        operations: [],
        lines: [bomLine({
          item: { ...ITEM_SUMMARY(STEEL), basePurchasePrice: 12.5 },
        })],
      }),
    };
    await renderAt('/boms/b1', craft);
    expect(await screen.findByText('BOM-20261128-0001', {}, WAIT)).toBeVisible();
    expect(screen.queryByText(L.fields.basePurchasePrice)).toBeNull();
  });

  it('R-133：详情成本块显示材料合计、工序合计与合计，不完整时列出原因', async () => {
    handlers = {
      ...handlers,
      'GET boms/b1': () => rawBom({
        lines: [],
        operations: [],
        unitCost: {
          materialCost: 27,
          operationCost: 8.5,
          totalCost: 35.5,
          complete: true,
          bomDocNo: 'BOM-20261128-0001',
          messages: [],
        },
      }),
    };
    await renderAt('/boms/b1', admin);
    expect(await screen.findByText(L.unitCost.title, {}, WAIT)).toBeVisible();
    expect(screen.getByText(L.unitCost.material)).toBeVisible();
    expect(screen.getByText(L.unitCost.operation)).toBeVisible();
    expect(screen.getByText(L.unitCost.total)).toBeVisible();
    expect(screen.getByText(/27\.00/u)).toBeVisible();
    expect(screen.getByText(/8\.50/u)).toBeVisible();
    expect(screen.getByText(/35\.50/u)).toBeVisible();

    handlers = {
      ...handlers,
      'GET boms/b1': () => rawBom({
        lines: [],
        operations: [],
        unitCost: {
          materialCost: 10,
          operationCost: 5,
          totalCost: 15,
          complete: false,
          bomDocNo: 'BOM-20261128-0001',
          messages: ['missing-purchase-price', 'missing-operation-price'],
        },
      }),
    };
    await renderAt('/boms/b1', admin);
    expect(
      await screen.findByText(L.unitCost.messages.missingPurchasePrice, {}, WAIT),
    ).toBeVisible();
    expect(screen.getByText(L.unitCost.messages.missingOperationPrice)).toBeVisible();
  });

  it('R-133：没有 items.viewPurchasePrice 时材料合计与合计显示无权查看，工序合计照常显示', async () => {
    handlers = {
      ...handlers,
      'GET boms/b1': () => rawBom({
        lines: [],
        operations: [],
        unitCost: {
          operationCost: 8.5,
          complete: true,
          bomDocNo: 'BOM-20261128-0001',
          messages: [],
        },
      }),
    };
    await renderAt('/boms/b1', craft);
    expect(await screen.findByText(L.unitCost.title, {}, WAIT)).toBeVisible();
    expect(screen.getAllByText(L.unitCost.hidden)).toHaveLength(2);
    expect(screen.getByText(/8\.50/u)).toBeVisible();
  });

  it('R-133：展开结构持有采购价动作时带 includeCost=1，没有时不带；等权限判定后只发一次请求', async () => {
    const user = userEvent.setup();
    await renderAt('/boms/b1', admin);
    await user.click(await screen.findByRole('button', { name: L.actions.explode }, WAIT));
    await screen.findByRole('dialog', { name: L.explode.title }, WAIT);
    await waitFor(
      () => expect(calls('GET', 'boms/explode')).toHaveLength(1),
      WAIT,
    );
    expect(calls('GET', 'boms/explode')[0]?.query?.includeCost).toBe('1');

    const before = calls('GET', 'boms/explode').length;
    await renderAt('/boms/b1', craft);
    await user.click(await screen.findByRole('button', { name: L.actions.explode }, WAIT));
    await screen.findByRole('dialog', { name: L.explode.title }, WAIT);
    await waitFor(
      () => expect(calls('GET', 'boms/explode').length).toBe(before + 1),
      WAIT,
    );
    expect(calls('GET', 'boms/explode').at(-1)?.query).not.toHaveProperty('includeCost');
  });

  it('R-133：加工单价列标明按件计价', () => {
    expect(enUS.boms.fields.unitPriceInRow).toContain('yuan/piece');
  });

  it.each([
    [admin, true, true, true, true],
    [craft, true, false, false, true],
    [planning, false, false, false, true],
  ] as const)(
    '详情的维护入口按角色显隐（管理员全开，工艺只能新建，计划只读）',
    async (grants, createChild, edit, voiding, explode) => {
      await renderAt('/boms/b1', grants);
      expect(await screen.findByText('BOM-20261128-0001', {}, WAIT)).toBeVisible();
      expect(await screen.findByText(new RegExp(STEEL.name), {}, WAIT)).toBeVisible();

      const child = screen.queryAllByRole('button', { name: L.actions.createChild });
      expect(child.length > 0).toBe(createChild);
      const editLink = screen.queryByRole('button', { name: L.actions.edit });
      expect(Boolean(editLink)).toBe(edit);
      const voidButton = screen.queryByRole('button', { name: L.actions.void });
      expect(Boolean(voidButton)).toBe(voiding);
      const explodeButton = screen.queryByRole('button', { name: L.actions.explode });
      expect(Boolean(explodeButton)).toBe(explode);
    },
  );

  it('展开结构：单层与多层切换按选定日期出树，没有价格键就不画金额列', async () => {
    const user = userEvent.setup();
    const multi = explodeResult({
      levels: 32,
      nodes: [
        explodeResult().nodes[0],
        {
          nodeId: 'n2', parentNodeId: 'n1', bomId: 'b2', docNo: 'BOM-20261128-0003',
          version: 'A', itemId: BOLT.id, item: ITEM_SUMMARY(BOLT),
          qtyPerUnit: 3, lossRate: 0, effectiveQty: 6.6, depth: 2,
        },
      ],
    });
    handlers = {
      ...handlers,
      'GET boms/explode': (call) =>
        call.query?.levels === 'all' ? multi : explodeResult(),
    };
    await renderAt('/boms/b1', admin);

    await user.click(await screen.findByRole('button', { name: L.actions.explode }, WAIT));
    const dialog = await screen.findByRole('dialog', { name: L.explode.title }, WAIT);
    const date = await screen.findByLabelText(L.explode.asOf, {}, WAIT);
    expect(date).toHaveAttribute('type', 'text');
    expect(screen.getByRole('textbox', { name: L.explode.asOf })).toBeVisible();
    fireEvent.change(date, { target: { value: '2026-06-01' } });
    await waitFor(
      () => expect(calls('GET', 'boms/explode').at(-1)?.query?.levels).toBe('1'),
      WAIT,
    );
    expect(screen.getAllByTestId('bom-node')).toHaveLength(1);
    expect(screen.queryByRole('columnheader', { name: L.explode.estimatedCost }))
      .not.toBeInTheDocument();

    await choose(user, L.explode.levels, L.explode.allLevels);
    await waitFor(
      () => expect(calls('GET', 'boms/explode').at(-1)?.query).toMatchObject({
        productId: PRODUCT.id, asOf: '2026-06-01', levels: 'all',
      }),
      WAIT,
    );
    expect(await screen.findByText(new RegExp(BOLT.name), {}, WAIT)).toBeVisible();
    expect(screen.getAllByTestId('bom-node')).toHaveLength(2);
    expect(dialog).toBeInTheDocument();
  });

  it('展开层级有 1/2/3/4/全部五档，选 2 只请求两阶，展开结果不提供导出', async () => {
    const user = userEvent.setup();
    await renderAt('/boms/b1', admin);
    await user.click(await screen.findByRole('button', { name: L.actions.explode }, WAIT));
    const dialog = await screen.findByRole('dialog', { name: L.explode.title }, WAIT);
    await user.click(await screen.findByRole('combobox', { name: L.explode.levels }, WAIT));
    for (const count of ['1', '2', '3', '4']) {
      expect(
        await screen.findByRole(
          'option',
          { name: L.explode.levelCount.replace('{{count}}', count) },
          WAIT,
        ),
      ).toBeVisible();
    }
    expect(await screen.findByRole('option', { name: L.explode.allLevels }, WAIT))
      .toBeVisible();
    await user.click(screen.getByRole('option', {
      name: L.explode.levelCount.replace('{{count}}', '2'),
    }));
    await waitFor(
      () => expect(calls('GET', 'boms/explode').at(-1)?.query?.levels).toBe('2'),
      WAIT,
    );
    // 详情头部有自己的导出；这里守的是展开结果里没有导出。
    expect(within(dialog).queryByRole('button', { name: /export/iu })).toBeNull();
  });

  it('展开结构有价格键时画金额列；成环则整次失败并给出提示', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET boms/explode': (call) => {
        if (call.query?.levels === '1')
          return explodeResult({
            totals: [
              {
                itemId: STEEL.id, code: STEEL.code, name: STEEL.name,
                unitCode: STEEL.unitCode, qty: 2.2,
                basePurchasePrice: 5, estimatedCost: 11,
              },
            ],
          });
        return Response.json(
          {
            error: {
              reason: 'BOM_CYCLE',
              message: 'BOM cycle',
              localizedMessage: { locale: 'en-US', message: '检测到 BOM 环，无法展开' },
            },
          },
          { status: 422 },
        );
      },
    };
    await renderAt('/boms/b1', admin);

    await user.click(await screen.findByRole('button', { name: L.actions.explode }, WAIT));
    await screen.findByRole('dialog', { name: L.explode.title }, WAIT);
    expect(
      await screen.findByRole('columnheader', { name: L.explode.estimatedCost }, WAIT),
    ).toBeVisible();

    await choose(user, L.explode.levels, L.explode.allLevels);
    expect(await screen.findByRole('alert', WAIT)).toHaveTextContent('检测到 BOM 环，无法展开');
    expect(screen.queryByTestId('bom-node')).not.toBeInTheDocument();
  });

  it('作废只有管理员能发请求', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'POST boms/b1/void': () => {
        stored.voided = true;
        return rawBom({ status: 'inactive' });
      },
    };
    await renderAt('/boms/b1', admin);

    await user.click(await screen.findByRole('button', { name: L.actions.void }, WAIT));
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(dialog).toBeInTheDocument();
    await user.click(within(dialog).getByTestId('void-reason-quick-typo'));
    await user.click(within(dialog).getByTestId('void-reason-confirm'));
    await waitFor(() => expect(stored.voided).toBe(true), WAIT);
    expect(calls('POST', 'boms/b1/void')[0]?.json).toEqual({
      reason: enUS.voidReason.quick.typo,
    });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('BOM 页面的内容自适应', () => {
  it('新建表单有标题、说明和限宽容器', async () => {
    await renderAt('/boms/new', admin);

    const form = await screen.findByRole('textbox', { name: L.fields.version }, WAIT);
    expect(screen.getByRole('heading', { name: L.newTitle })).toBeVisible();
    expect(screen.getByText(L.newDescription)).toBeVisible();
    expect(form.closest('form')?.closest('.max-w-3xl')).not.toBeNull();
  });

  it('编辑表单带 BOM 编号的说明，也限宽', async () => {
    await renderAt('/boms/b1/edit', admin);

    const version = await screen.findByRole('textbox', { name: L.fields.version }, WAIT);
    expect(screen.getByRole('heading', { name: L.editTitle })).toBeVisible();
    expect(
      await screen.findByText(
        L.editDescription.replace('{{docNo}}', rawBom().docNo),
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(version.closest('form')?.closest('.max-w-3xl')).not.toBeNull();
  });

  it('成品选择器铺满所在栏，保存与取消是常规按钮且带图标', async () => {
    await renderAt('/boms/new', admin);

    const product = await screen.findByRole('combobox', { name: L.fields.product }, WAIT);
    expect(product).toHaveClass('w-full');
    const save = screen.getByRole('button', { name: L.actions.save });
    expect(save.tagName).toBe('BUTTON');
    expect(save.querySelector('svg')).not.toBeNull();
    const cancel = screen.getByRole('button', { name: enUS.actions.cancel });
    expect(cancel.tagName).toBe('BUTTON');
    expect(cancel.querySelector('svg')).not.toBeNull();
  });

  it('列表主操作是常规高度且左侧有图标', async () => {
    await renderAt('/boms', admin);

    const create = await screen.findByRole('button', { name: L.actions.new }, WAIT);
    expect(create).toHaveClass('h-8');
    expect(create.querySelector('svg')).not.toBeNull();
  });

  it('空态写明原因与下一步，有权限时给带图标的新建入口并可进入新建页', async () => {
    const user = userEvent.setup();
    handlers = { ...handlers, 'GET boms': () => page() };
    await renderAt('/boms', admin);

    await screen.findByRole('status', WAIT);
    expect(screen.getByText(L.empty)).toBeVisible();
    const buttons = screen.getAllByRole('button', { name: L.actions.new });
    expect(buttons).toHaveLength(2);
    expect(buttons[1]!.querySelector('svg')).not.toBeNull();
    await user.click(buttons[1]!);

    await screen.findByRole('textbox', { name: L.fields.version }, WAIT);
    expect(screen.getByRole('heading', { name: L.newTitle })).toBeVisible();
    expect(screen.getByTestId('location')).toHaveTextContent('/boms/new');
  });

  it('没有新建权限时空态不放新建入口', async () => {
    handlers = { ...handlers, 'GET boms': () => page() };
    await renderAt('/boms', planning);

    await screen.findByRole('status', WAIT);
    expect(
      screen.queryByRole('button', { name: L.actions.new }),
    ).not.toBeInTheDocument();
  });

  it('干净表单点取消直接离开，不弹确认', async () => {
    const user = userEvent.setup();
    await renderAt('/boms/new', admin);

    await screen.findByRole('textbox', { name: L.fields.version }, WAIT);
    await user.click(screen.getByRole('button', { name: enUS.actions.cancel }));

    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent('/boms'),
      WAIT,
    );
    await waitFor(
      () =>
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument(),
      WAIT,
    );
  });

  it('脏表单点取消先确认，点放弃才离开', async () => {
    const user = userEvent.setup();
    await renderAt('/boms/new', admin);

    const version = await screen.findByRole('textbox', { name: L.fields.version }, WAIT);
    await user.type(version, 'A');
    await user.click(screen.getByRole('button', { name: enUS.actions.cancel }));

    const dialog = await screen.findByRole('alertdialog', WAIT);
    expect(dialog).toHaveTextContent(L.newTitle);
    expect(screen.getByTestId('location')).toHaveTextContent('/boms/new');
    await user.click(within(dialog).getByRole('button', { name: L.actions.discard }));
    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent('/boms'),
      WAIT,
    );
  });

  it('窄屏把列表渲染成卡片而不是表格', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    await renderAt('/boms', admin);

    await screen.findByText('BOM-20261128-0001', {}, WAIT);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    const cards = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(cards).toHaveLength(1);
    expect(
      within(cards[0]!).getByRole('link', { name: 'BOM-20261128-0001' }),
    ).toBeVisible();
    expect(
      within(cards[0]!).getByRole('button', { name: L.actionsFor.replace('{{name}}', 'BOM-20261128-0001') }),
    ).toBeVisible();
  });
});
