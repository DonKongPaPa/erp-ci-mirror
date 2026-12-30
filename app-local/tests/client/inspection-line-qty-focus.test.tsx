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
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import InspectionDetailPage from '../../client/pages/inspections/detail.js';
import InspectionEditPage from '../../client/pages/inspections/edit.js';
import InspectionsPage from '../../client/pages/inspections/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * A5 事故回归：检验单明细行数量框逐字键入时，首字符后输入框失焦、后续字符丢失。
 * 根因是行内 columns 每次渲染重建内联 cell 闭包，DataTable 直接走 flexRender 会按新组件类型
 * 重挂整格；这里逐字键入并断言每一步焦点还在同一个输入框上、值逐字累积。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-28T08:00:00.000Z';
const notFound = () => new Response(null, { status: 404 });
const page = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});

const ITEM = {
  id: 'i1',
  code: 'M2611280001',
  name: 'Sample Steel Sheet',
  spec: null,
  unitCode: 'KG',
};
const SUPPLIER = { id: 's1', code: 'SU1', name: 'Sample Vendor' };
const ORDER = {
  id: 'po1',
  orderNo: 'CG-20261128-0001',
  orderDate: '2026-11-28',
};
const INSPECTOR = { userId: 'u1', name: 'Sample Inspector' };
const CREATOR = { userId: 'u2', name: 'Sample Creator' };
const ITEM_SUMMARY = [
  {
    code: ITEM.code,
    name: ITEM.name,
    spec: ITEM.spec,
    unitCode: ITEM.unitCode,
  },
];
const LINE = {
  id: 'l1',
  itemId: ITEM.id,
  item: ITEM,
  purchaseQty: 10,
  inspectionTypeCode: 'full',
  receivedQty: 50,
  inspectionQty: 50,
  qualifiedQty: 50,
  unqualifiedQty: 0,
  releasableQty: 50,
  returnQty: 0,
  samplingQty: 0,
  samplingQualifiedQty: 0,
  lossQty: 0,
  retainedQty: 0,
  note: null,
};
const rawInspection = {
  id: 'ins1',
  docNo: 'JY-20261128-0001',
  inspectionDate: '2026-11-28',
  status: 'pending',
  purchaseOrder: ORDER,
  supplier: SUPPLIER,
  inspector: INSPECTOR,
  remark: 'Sample remark',
  createdAt: NOW,
  updatedAt: NOW,
  itemSummary: ITEM_SUMMARY,
  createdBy: CREATOR,
  lines: [LINE],
  files: [],
};

const L = enUS.inspections;
const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
/** 质量员：读、建、改、完成，与真实角色同权。 */
const inspector: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('inspectionOrders', ['view', 'create', 'update', 'complete']),
  ],
};

let permissions: AuthorizationSnapshot;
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

async function renderAt(route: string) {
  permissions = inspector;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/inspections' element={<InspectionsPage />}>
          <Route path=':inspectionId' element={<InspectionDetailPage />}>
            <Route path='edit' element={<InspectionEditPage />} />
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
          (resolver) =>
            new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  handlers = {
    'GET inspections': () => page(),
    'GET inspections/ins1': () => rawInspection,
    'GET person-options': () => page(),
  };
});

/** 模拟逐字键入：点进输入框、全选后逐个 keypress，每一步都断言焦点与当前值。 */
async function typeCharByChar(
  user: ReturnType<typeof userEvent.setup>,
  input: HTMLElement,
  text: string,
): Promise<void> {
  await user.click(input);
  await user.keyboard('{Control>}a{/Control}');
  for (const [index, char] of [...text].entries()) {
    await user.keyboard(char);
    expect(document.activeElement).toBe(input);
    expect(input).toHaveValue(text.slice(0, index + 1));
  }
}

describe('检验单明细行数量框逐字键入保持焦点', () => {
  it.each([
    ['合格数量', L.fields.qualifiedQtyLine, '50'],
    ['收货数量', L.fields.receivedQtyLine, '50'],
    ['抽检数量', L.fields.samplingQtyLine, '0'],
  ])(
    '%s：逐字键入 10 不丢字符且输入框不失焦',
    async (_field, template, initial) => {
      const user = userEvent.setup();
      await renderAt('/inspections/ins1/edit');
      const input = await screen.findByRole(
        'textbox',
        { name: template.replace('{{n}}', '1') },
        WAIT,
      );
      expect(input).toHaveValue(initial);
      await typeCharByChar(user, input, '10');
      expect(input).toHaveValue('10');
      expect(input.isConnected).toBe(true);
      expect(document.activeElement).toBe(input);
    },
  );

  it('整段填入与上下箭头微调行为不变', async () => {
    const user = userEvent.setup();
    await renderAt('/inspections/ins1/edit');
    const input = await screen.findByRole(
      'textbox',
      { name: L.fields.receivedQtyLine.replace('{{n}}', '1') },
      WAIT,
    );
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input).toHaveValue('51');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveValue('50');
    fireEvent.change(input, { target: { value: '10' } });
    expect(input).toHaveValue('10');
    await user.click(input);
    await user.keyboard('{Control>}a{/Control}');
    await user.paste('12');
    expect(input).toHaveValue('12');
  });
});
