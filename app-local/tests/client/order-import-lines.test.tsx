import { apiClientToken } from '@nocobase/app-client';
import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import PurchaseOrderNewPage from '../../client/pages/purchase-orders/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-SAL-007 / RS-PUR-017：新建订单表单的「批量导入」把文件解析成明细行，
 * 不落库；模板按现有明细字段下载。数据一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const pageOf = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 100,
});
const notFound = () => new Response(null, { status: 404 });

const SELF = { userId: 'u-self', name: 'Demo Buyer' };
const PARTNER = {
  id: 'p1',
  code: 'SU202611080002',
  name: 'Sample Vendor Co.',
  status: 'active',
};
const ITEM = {
  id: 'i1',
  code: 'M-20261128-0001',
  name: 'Sample Steel Sheet',
  spec: null,
  itemType: 'material',
  categoryCode: null,
  unitCode: 'KG',
  status: 'active',
};
/** 预览里回来的物料不在 GET items 的第一页里，用来证明页面把它并进了显示列表。 */
const IMPORTED_ITEM = {
  id: 'i9',
  code: 'M-20261128-0009',
  name: 'Imported Bracket',
  spec: '3mm',
  itemType: 'material',
  categoryCode: null,
  unitCode: 'PCS',
  status: 'active',
};
const WAREHOUSE = { id: 'w1', code: 'WH01', name: 'Sample Warehouse', status: 'active' };

const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
/** 日常采购员：能建采购订单，但没有系统设置导入页的权限。 */
const buyer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('purchaseOrders', ['view', 'create', 'update']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
    grant('suppliers', ['view']),
    grant('bizDict', ['view']),
    grant('bizOptions', ['view']),
  ],
};
/** 只读采购：表单不给写，也就不该有批量导入。 */
const reader: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('purchaseOrders', ['view']),
    grant('items', ['view']),
    grant('inventory', ['warehouseView']),
    grant('suppliers', ['view']),
    grant('bizDict', ['view']),
    grant('bizOptions', ['view']),
  ],
};

let permissions: AuthorizationSnapshot = buyer;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({
  data: { user: { id: SELF.userId, name: SELF.name }, session: { id: 's-1' } },
}));

async function renderForm() {
  return renderWithApp(
    <AuthenticationProvider>
      <PurchaseOrderNewPage />
    </AuthenticationProvider>,
    {
      route: '/purchase-orders/new',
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

/** 预览响应：一行正常，行号从 2 起（表头是第 1 行）。 */
const previewOf = (rows: readonly unknown[], items: readonly unknown[] = [IMPORTED_ITEM]) => ({
  token: 'tok-1',
  rowCount: rows.length,
  headers: ['itemCode', 'qty', 'price', 'taxRate', 'deliveryDate', 'note'],
  issues: [],
  preview: { rows, items, warehouses: [] },
});

function fileOf(text: string): File {
  const file = new File([text], 'orderLines.csv', { type: 'text/csv' });
  return file;
}

async function chooseFile(text: string): Promise<void> {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  expect(input, '表单里要有隐藏的文件输入').not.toBeNull();
  fireEvent.change(input, { target: { files: [fileOf(text)] } });
  await waitFor(() => {
    expect(calls('POST', 'imports/purchaseOrderLines/parse').length).toBe(1);
  }, WAIT);
}

const CSV = 'itemCode,qty,price,taxRate,deliveryDate,note\r\nM-20261128-0009,5,12.5,13,2026-12-10,样例备注\r\n';

// jsdom 的 FormData 与 Request 序列化不兼容；夹具只按 method/path 记录，body 不进 Request。
beforeEach(() => {
  const NativeRequest = globalThis.Request;
  vi.stubGlobal('Request', class extends NativeRequest {
    public constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(input, init?.body instanceof FormData ? { ...init, body: undefined } : init);
    }
  });
});
afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  permissions = buyer;
  answer = (call) => {
    if (call.method === 'GET' && call.path === 'items') return pageOf(ITEM);
    if (call.method === 'GET' && call.path === 'items/options') {
      return pageOf({ ...ITEM, unit: 'KG' });
    }
    if (call.method === 'GET' && call.path === 'suppliers/options') return pageOf(PARTNER);
    if (call.method === 'GET' && call.path === 'warehouses') return pageOf(WAREHOUSE);
    if (call.method === 'GET' && call.path === 'person-options') return pageOf(SELF);
    if (call.method === 'GET' && call.path === 'biz-dict/entries') return pageOf();
    return notFound();
  };
});

describe('RS-SAL-007 / RS-PUR-017 订单表单批量导入', () => {
  it('新建表单有「批量导入」与可下载的明细模板', async () => {
    await renderForm();
    expect(
      await screen.findByRole('button', { name: enUS.orderDocs.importLines.label }, WAIT),
    ).toBeInTheDocument();
    const template = await screen.findByRole('link', {
      name: enUS.orderDocs.importLines.template,
    }, WAIT);
    expect(template).toHaveAttribute('download', 'orderLines.csv');
    expect(template.getAttribute('href') ?? '').toContain('import-samples/orderLines.csv');
  });

  it('导入后把行填进明细表：物料名称、数量、单价、税率、交期、备注', async () => {
    await renderForm();
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'imports/purchaseOrderLines/parse') {
        expect(call.query?.preview).toBe('true');
        return previewOf([
          {
            row: 2,
            values: {
              itemCode: IMPORTED_ITEM.code,
              qty: '5',
              price: '12.5',
              taxRate: '13',
              deliveryDate: '2026-12-10',
              note: '样例备注',
            },
            ids: { itemId: IMPORTED_ITEM.id },
            issues: [],
          },
          {
            row: 3,
            values: {
              itemCode: ITEM.code,
              qty: '2',
              price: '',
              taxRate: '',
              deliveryDate: '',
              note: '',
            },
            ids: { itemId: ITEM.id },
            issues: [],
          },
        ]);
      }
      if (call.method === 'GET' && call.path === 'items') return pageOf(ITEM);
      if (call.method === 'GET' && call.path === 'items/options') return pageOf({ ...ITEM, unit: 'KG' });
      if (call.method === 'GET' && call.path === 'suppliers/options') return pageOf(PARTNER);
      if (call.method === 'GET' && call.path === 'warehouses') return pageOf(WAREHOUSE);
      if (call.method === 'GET' && call.path === 'person-options') return pageOf(SELF);
      if (call.method === 'GET' && call.path === 'biz-dict/entries') return pageOf();
      return notFound();
    };

    await renderForm();
    const importButton = await screen.findByRole(
      'button',
      { name: enUS.orderDocs.importLines.label },
      WAIT,
    );
    await waitFor(() => expect(importButton).toBeEnabled(), WAIT);
    await chooseFile(CSV);

    await waitFor(() => expect(screen.getByText('2 lines')).toBeVisible(), WAIT);
    const firstItem = await screen.findByRole(
      'button',
      { name: enUS.orderDocs.fields.itemInLine.replace('{{row}}', '1') },
      WAIT,
    );
    // 预览里回来的物料不在 GET items 的列表里，也要显示编码与名称。
    expect(firstItem).toHaveTextContent(IMPORTED_ITEM.code);
    expect(firstItem).toHaveTextContent(IMPORTED_ITEM.name);
    expect(
      screen.getByRole('textbox', {
        name: enUS.orderDocs.fields.qtyInLine.replace('{{row}}', '1'),
      }),
    ).toHaveValue('5');
    expect(
      screen.getByRole('textbox', {
        name: enUS.orderDocs.fields.priceInLine.replace('{{row}}', '1'),
      }),
    ).toHaveValue('12.5');
    expect(
      screen.getByRole('textbox', {
        name: enUS.orderDocs.fields.noteInLine.replace('{{row}}', '1'),
      }),
    ).toHaveValue('样例备注');
    expect(
      screen.getByLabelText(enUS.orderDocs.fields.deliveryDateInLine.replace('{{row}}', '1')),
    ).toHaveValue('2026-12-10');
    // 第二行也填进来了，且没有把表单里的第一行顶掉。
    expect(
      await screen.findByRole(
        'button',
        { name: enUS.orderDocs.fields.itemInLine.replace('{{row}}', '2') },
        WAIT,
      ),
    ).toHaveTextContent(ITEM.code);
  });

  it('任一行有错时整批不填，只把行号与原因提示出来', async () => {
    await renderForm();
    answer = (call) => {
      if (call.method === 'POST' && call.path === 'imports/purchaseOrderLines/parse') {
        return previewOf([
          {
            row: 2,
            values: { itemCode: 'NO-SUCH-ITEM', qty: '1', price: '', taxRate: '', deliveryDate: '', note: '' },
            ids: {},
            issues: [{
              row: 2,
              code: 'IMPORT_VALUE_INVALID',
              message: '取值不符合约束: itemCode',
            }],
          },
        ], []);
      }
      return notFound();
    };

    await renderForm();
    await chooseFile('itemCode,qty\r\nNO-SUCH-ITEM,1\r\n');
    // 提示里带行号与原因；明细还是空的，不落半张单。
    expect(await screen.findByText(/取值不符合约束: itemCode/u, {}, WAIT)).toBeInTheDocument();
    expect(screen.getAllByText('0 lines').length).toBeGreaterThan(0);
    expect(
      screen.queryByRole('button', {
        name: enUS.orderDocs.fields.itemInLine.replace('{{row}}', '1'),
      }),
    ).not.toBeInTheDocument();
  });

  it('没有建单权限的账号看不到批量导入：入口只看 create', async () => {
    permissions = reader;
    await renderForm();
    // 先等到「没有写权限」的说明，证明权限已判定，再断言入口不在。
    expect(await screen.findByText(enUS.erp.form.noWrite, {}, WAIT)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: enUS.orderDocs.importLines.label }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: enUS.orderDocs.importLines.template }),
    ).not.toBeInTheDocument();
  });
});
