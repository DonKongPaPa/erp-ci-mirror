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
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import TransferDetailPage from '../../client/pages/transfer/detail.js';
import TransferEditPage from '../../client/pages/transfer/edit.js';
import TransferListPage from '../../client/pages/transfer/index.js';
import TransferNewPage from '../../client/pages/transfer/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/** R-020 波 2：调拨单页面。真实 hook 与路由容器，HTTP 用夹具；数据一律编造。 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-27T08:00:00.000Z';
const notFound = () => new Response(null, { status: 404 });
const page = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});

const WAREHOUSE_IN = { id: 'w1', code: 'WH01', name: 'Sample Destination', status: 'active' };
const WAREHOUSE_OUT = { id: 'w2', code: 'WH02', name: 'Sample Source', status: 'active' };
const HANDLER = {
  userId: 'u1',
  name: 'Sample Handler',
  departmentId: 'd1',
  departmentName: 'Sample Dept',
};
const ITEM = {
  id: 'i1',
  code: 'M2611180001',
  name: 'Sample Steel Sheet',
  spec: null,
  itemType: 'material',
  categoryCode: null,
  unitCode: 'KG',
  status: 'active',
};
const L = enUS.transfer;

type Raw = Record<string, unknown>;
function rawTransfer(overrides: Raw = {}): Raw {
  return {
    id: 't1',
    docNo: 'DB-20261127-0001',
    docDate: '2026-11-27',
    status: 'draft',
    warehouseIn: { id: WAREHOUSE_IN.id, name: WAREHOUSE_IN.name },
    warehouseOut: { id: WAREHOUSE_OUT.id, name: WAREHOUSE_OUT.name },
    handler: { userId: HANDLER.userId, name: HANDLER.name },
    remark: 'Sample remark',
    createdAt: NOW,
    updatedAt: NOW,
    lines: [
      {
        id: 'l1',
        itemId: ITEM.id,
        qty: 10,
        transferQty: 8,
        note: null,
        item: {
          id: ITEM.id, code: ITEM.code, name: ITEM.name,
          spec: null, unitCode: ITEM.unitCode,
        },
      },
    ],
    files: [],
    ...overrides,
  };
}
const listRow = (overrides: Raw = {}): Raw => {
  const { lines: _lines, files: _files, ...rest } = rawTransfer(overrides);
  return rest;
};

const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const warehouse: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('transfers', ['view', 'create', 'update', 'post', 'void']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
    grant('bizOptions', ['view']),
  ],
};

let permissions: AuthorizationSnapshot;
let storedCreated: Raw = {};
let posted = false;
let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;
const answer = (call: ApiCall): unknown => {
  const handler = handlers[`${call.method} ${call.path}`];
  return handler ? handler(call) : notFound();
};
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/transfers' element={<TransferListPage />} />
        <Route path='/transfers/new' element={<TransferNewPage />} />
        <Route path='/transfers/:transferId' element={<TransferDetailPage />} />
        <Route path='/transfers/:transferId/edit' element={<TransferEditPage />} />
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
          (resolver) =>
            new AuthorizationClient(resolver.resolve(apiClientToken)),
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
  storedCreated = {};
  posted = false;
  handlers = {
    'GET items': () => page(ITEM),
    'GET warehouses': () => page(WAREHOUSE_IN, WAREHOUSE_OUT),
    'GET person-options': () => page(HANDLER),
    'GET transfers': () => page(listRow({ status: posted ? 'posted' : 'draft' })),
    'GET transfers/t1': () => rawTransfer({ status: posted ? 'posted' : 'draft' }),
  };
});

describe('R-020 调拨单页面', () => {
  it('经办人下拉先输入再搜索：输入前不发请求，请求带 q', async () => {
    const user = userEvent.setup();
    await renderAt('/transfers/new', warehouse);
    const combo = await screen.findByRole('combobox', { name: L.fields.handler }, WAIT);
    await user.click(combo);
    expect(calls('GET', 'person-options')).toHaveLength(0);
    await user.type(
      await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
      'Sample',
    );
    await waitFor(
      () => expect(calls('GET', 'person-options').at(-1)?.query?.q).toBe('Sample'),
      WAIT,
    );
    await user.click(
      await screen.findByRole('option', { name: 'Sample Handler · Sample Dept' }, WAIT),
    );
    await waitFor(
      () =>
        expect(
          screen.getByRole('combobox', { name: L.fields.handler }),
        ).toHaveTextContent('Sample Handler · Sample Dept'),
      WAIT,
    );
  });

  it('列表的物品摘要列显示编码、名称、规格与条码', async () => {
    handlers = {
      ...handlers,
      'GET transfers': () => page(listRow({
        itemSummary: {
          id: ITEM.id, code: ITEM.code, name: ITEM.name,
          spec: 'SPEC-A', unitCode: ITEM.unitCode,
          barcode: 'BC-0001', categoryCode: 'CAT-01',
        },
      })),
    };
    await renderAt('/transfers', warehouse);
    expect(
      await screen.findByRole('columnheader', { name: L.columns.itemSummary }, WAIT),
    ).toBeVisible();
    const summary = await screen.findByText(
      `${ITEM.code} ${ITEM.name} SPEC-A BC-0001`,
      {},
      WAIT,
    );
    expect(summary).toBeVisible();
    // 摘要在列表行里，与单号同处一行。
    const row = summary.closest('tr');
    expect(row).not.toBeNull();
    expect(within(row!).getByText('DB-20261127-0001')).toBeVisible();
  });

  it('明细列出规格、单位、类目与条码四列，值来自物料主档', async () => {
    handlers = {
      ...handlers,
      'GET transfers/t1': () => rawTransfer({
        lines: [{
          id: 'l1', itemId: ITEM.id, qty: 10, transferQty: 8, note: null,
          item: {
            id: ITEM.id, code: ITEM.code, name: ITEM.name,
            spec: '0.5mm', unitCode: ITEM.unitCode,
            barcode: 'BC-0001', categoryCode: 'CAT-01',
          },
        }],
      }),
    };
    await renderAt('/transfers/t1', warehouse);
    for (const name of [L.fields.spec, L.fields.unit, L.fields.category, L.fields.barcode]) {
      expect(await screen.findByRole('columnheader', { name }, WAIT)).toBeVisible();
    }
    // 规格在物品摘要与新列里各出现一次，两处都来自同一条物料主档。
    expect((await screen.findAllByText('0.5mm', {}, WAIT)).length).toBeGreaterThan(0);
    expect(await screen.findByText('CAT-01', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('BC-0001', {}, WAIT)).toBeVisible();
  });

  it('调入仓与调出仓同组相邻，没有现成默认仓就不预填', async () => {
    await renderAt('/transfers/new', warehouse);
    const into = await screen.findByRole('combobox', { name: L.fields.warehouseIn }, WAIT);
    const out = await screen.findByRole('combobox', { name: L.fields.warehouseOut }, WAIT);
    const group = into.closest('[data-testid="transfer-warehouses"]');
    expect(group, '两个仓库选择器要在同一个分组里').not.toBeNull();
    expect(group).toBe(out.closest('[data-testid="transfer-warehouses"]'));
    // 分组里只有这两个仓库选择器，别的表头字段不夹在中间。
    expect(within(group!).getAllByRole('combobox')).toEqual([into, out]);
    // 仓库列表里有值，但界面没有「用户默认仓库」这一概念，不能凭空预填。
    expect(into).toHaveTextContent(L.form.choose);
    expect(out).toHaveTextContent(L.form.choose);
  });

  it('新建默认三行，提交时只送填过的行，实调默认等于申请数', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'GET items': () => page({ ...ITEM, spec: 'SPEC-A', categoryCode: 'CAT-01', barcode: 'BC-0001' }),
      'POST transfers': (call) => {
        storedCreated = call.json as Raw;
        return rawTransfer({ id: 't9', docNo: 'DB-20261127-0002' });
      },
      'GET transfers/t9': () => rawTransfer({ id: 't9', docNo: 'DB-20261127-0002' }),
    };
    const view = await renderAt('/transfers/new', warehouse);

    // 默认三行，未填的行不发给端点、也不参与校验。
    expect(await screen.findAllByRole('button', { name: L.actions.removeLine }, WAIT)).toHaveLength(3);
    await choose(user, L.fields.warehouseIn, WAREHOUSE_IN.name);
    await choose(user, L.fields.warehouseOut, WAREHOUSE_OUT.name);
    await choose(user, L.fields.itemLine.replace('{{n}}', '1'), `${ITEM.code} ${ITEM.name}`);
    // 选物料后带出规格 / 类目 / 条码只读摘要，提交体里不带这四个属性。
    expect(await screen.findByText('SPEC-A', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('CAT-01', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('BC-0001', {}, WAIT)).toBeVisible();
    fireEvent.change(
      await screen.findByRole('textbox', { name: L.fields.qtyLine.replace('{{n}}', '1') }, WAIT),
      { target: { value: '10' } },
    );
    await user.click(await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT));

    await waitFor(() => expect(Object.keys(storedCreated).length).toBeGreaterThan(0), WAIT);
    expect(storedCreated).toEqual({
      transferInWarehouseId: WAREHOUSE_IN.id,
      transferOutWarehouseId: WAREHOUSE_OUT.id,
      docDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/u),
      remark: '',
      fileIds: [],
      lines: [{ itemId: ITEM.id, qty: 10, transferQty: 10 }],
    });
    expect(view.toasts()).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'success' })]),
    );
  });

  it('R-071 条目 7：连续新建默认勾选，保存后留在本页并保留两个仓库', async () => {
    const user = userEvent.setup();
    let created = 0;
    handlers = {
      ...handlers,
      'GET items': () => page({ ...ITEM, spec: 'SPEC-A', categoryCode: 'CAT-01', barcode: 'BC-0001' }),
      'POST transfers': () => {
        created += 1;
        return rawTransfer({ id: 't9', docNo: 'DB-20261127-0002' });
      },
      'GET transfers/t9': () => rawTransfer({ id: 't9', docNo: 'DB-20261127-0002' }),
    };
    await renderAt('/transfers/new', warehouse);

    const continuous = await screen.findByRole(
      'checkbox', { name: L.fields.continuousCreate }, WAIT,
    );
    expect(continuous).toBeChecked();

    await choose(user, L.fields.warehouseIn, WAREHOUSE_IN.name);
    await choose(user, L.fields.warehouseOut, WAREHOUSE_OUT.name);
    await choose(user, L.fields.itemLine.replace('{{n}}', '1'), `${ITEM.code} ${ITEM.name}`);
    fireEvent.change(
      await screen.findByRole('textbox', { name: L.fields.qtyLine.replace('{{n}}', '1') }, WAIT),
      { target: { value: '10' } },
    );
    await user.click(await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT));

    await waitFor(() => expect(created).toBe(1), WAIT);
    // 不跳详情：仍在新建页，两个仓库保留，明细换回空行。
    expect(await screen.findByRole('heading', { name: L.newTitle }, WAIT)).toBeVisible();
    await waitFor(() => {
      expect(
        screen.getByRole('combobox', { name: L.fields.warehouseIn }).textContent,
      ).toContain(WAREHOUSE_IN.name);
      expect(
        screen.getByRole('combobox', { name: L.fields.warehouseOut }).textContent,
      ).toContain(WAREHOUSE_OUT.name);
      expect(
        screen.getByRole('combobox', { name: L.fields.itemLine.replace('{{n}}', '1') }).textContent,
      ).not.toContain(ITEM.code);
    }, WAIT);
  });

  it('申请数量框带物料单位与步长，负号被拦、超小数位出红字且提交值仍是数字', async () => {
    const user = userEvent.setup();
    const stored: Raw = {};
    handlers = {
      ...handlers,
      'POST transfers': (call) => {
        stored.created = call.json;
        return rawTransfer({ id: 't9', docNo: 'DB-20261127-0002' });
      },
      'GET transfers/t9': () => rawTransfer({ id: 't9', docNo: 'DB-20261127-0002' }),
    };
    await renderAt('/transfers/new', warehouse);
    await choose(user, L.fields.warehouseIn, WAREHOUSE_IN.name);
    await choose(user, L.fields.warehouseOut, WAREHOUSE_OUT.name);
    await choose(user, L.fields.itemLine.replace('{{n}}', '1'), `${ITEM.code} ${ITEM.name}`);

    const qtyName = L.fields.qtyLine.replace('{{n}}', '1');
    const qty = () => screen.findByRole('textbox', { name: qtyName }, WAIT);
    await qty();
    expect(await qty()).toHaveAttribute('inputmode', 'decimal');
    expect(
      await within((await qty()).parentElement as HTMLElement).findByText(ITEM.unitCode),
    ).toBeVisible();

    fireEvent.keyDown(await qty(), { key: 'ArrowUp' });
    expect(await qty()).toHaveValue('1');
    fireEvent.change(await qty(), { target: { value: '-3' } });
    expect(await qty()).toHaveValue('3');

    fireEvent.change(await qty(), { target: { value: '1.23456' } });
    await user.click(await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT));
    expect(await screen.findByText(L.errors.qtyInvalid, {}, WAIT)).toBeVisible();
    expect(stored.created).toBeUndefined();

    fireEvent.change(await qty(), { target: { value: '2.5' } });
    await user.click(await screen.findByRole('button', { name: L.actions.saveDraft }));
    await waitFor(() => expect(stored.created).toBeDefined(), WAIT);
    expect(stored.created.lines[0].qty).toBe(2.5);
  });

  // 缺陷 4：慢请求下守卫不能把「保存草稿」后的导航挡住。
  it('a slow create still opens the detail without a discard prompt', async () => {
    const user = userEvent.setup();
    const saved = rawTransfer({ id: 't-slow', docNo: 'DB-20261127-0003' });
    handlers = {
      ...handlers,
      'POST transfers': async () => {
        await new Promise((resolve) => setTimeout(resolve, 80));
        return saved;
      },
      'GET transfers/t-slow': () => saved,
    };
    await renderAt('/transfers/new', warehouse);
    // R-071 条目 7 之后默认连续新建；这条验的是保存后的导航，先取消勾选。
    await user.click(
      await screen.findByRole('checkbox', { name: L.fields.continuousCreate }, WAIT),
    );
    await choose(user, L.fields.warehouseIn, WAREHOUSE_IN.name);
    await choose(user, L.fields.itemLine.replace('{{n}}', '1'), `${ITEM.code} ${ITEM.name}`);
    fireEvent.change(
      await screen.findByRole('textbox', { name: L.fields.qtyLine.replace('{{n}}', '1') }, WAIT),
      { target: { value: '10' } },
    );
    await user.click(await screen.findByRole('button', { name: L.actions.saveDraft }, WAIT));
    // 这个夹具没有 LocationProbe：详情的单号出现才说明慢保存后的导航真的发生了。
    expect(await screen.findByText('DB-20261127-0003', {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('过账前先确认，明确说明过账才改库存，确认前不发请求', async () => {
    const user = userEvent.setup();
    handlers = {
      ...handlers,
      'POST transfers/t1/post': () => {
        posted = true;
        return {
        transfer: rawTransfer({ status: 'posted' }),
        outDocId: 'd1',
        inDocId: 'd2',
        };
      },
      'GET stock-docs': () => page(
        { id: 'd1', docNo: 'CK-0001', docType: 'out', reason: 'other_out', status: 'posted' },
        { id: 'd2', docNo: 'RK-0001', docType: 'in', reason: 'other_in', status: 'posted' },
      ),
    };
    await renderAt('/transfers/t1', warehouse);
    const postButton = await screen.findByRole('button', { name: L.actions.post }, WAIT);
    await user.click(postButton);
    const dialog = await screen.findByRole('alertdialog', {}, WAIT);
    expect(within(dialog).getByText(L.postDescription)).toBeVisible();
    expect(calls('POST', 'transfers/t1/post')).toHaveLength(0);

    await user.click(within(dialog).getByRole('button', { name: L.actions.post }));
    await waitFor(() => expect(calls('POST', 'transfers/t1/post')).toHaveLength(1), WAIT);
    const out = await screen.findByTestId('transfer-out-doc', {}, WAIT);
    expect(out).toHaveAttribute('href', '/outbound-orders/d1');
    const inbound = await screen.findByTestId('transfer-in-doc', {}, WAIT);
    expect(inbound).toHaveAttribute('href', '/inbound-orders/d2');
  });
});
