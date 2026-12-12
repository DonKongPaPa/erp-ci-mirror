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
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import InspectionDetailPage from '../../client/pages/inspections/detail.js';
import InspectionNewPage from '../../client/pages/inspections/new.js';
import InspectionsPage from '../../client/pages/inspections/index.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * IPQC / FQC / OQC 的来源单据选择器：每个场景点按钮 → 弹窄读选择器 → 选一张。
 * 表单存的是单据 id，回显的是单号；控件是按钮 + 只读回显，不是手输 UUID 的文本框。
 */
const T = 15_000;
const WAIT = { timeout: T };
const AT = '2026-12-04T10:00:00.000Z';
const L = enUS.inspections;
const notFound = () => new Response(null, { status: 404 });
const pageOf = <T,>(items: readonly T[]) => ({
  items: [...items], total: items.length, page: 1, pageSize: 20,
});
const admin: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const ITEM = {
  id: 'item1', code: 'ITEM-1', name: 'Sample product', spec: null, unit: 'PCS',
};

const CASES = [
  {
    scene: 'ipqc',
    path: 'inspections/source-work-orders',
    id: 'wo-1',
    docNo: 'GD-20261204-0001',
    option: {
      id: 'wo-1', docNo: 'GD-20261204-0001', status: 'online',
      product: { code: 'PRD-1', name: 'Sample product' },
    },
    field: L.fields.workOrder,
  },
  {
    scene: 'fqc',
    path: 'inspections/source-production-receipts',
    id: 'rk-1',
    docNo: 'RK-20261204-0001',
    option: {
      id: 'rk-1', docNo: 'RK-20261204-0001', docDate: '2026-12-04',
      warehouseName: 'Sample warehouse',
    },
    field: L.fields.stockDoc,
  },
  {
    scene: 'oqc',
    path: 'inspections/source-sales-issues',
    id: 'ck-1',
    docNo: 'CK-20261204-0001',
    option: {
      id: 'ck-1', docNo: 'CK-20261204-0001', docDate: '2026-12-04',
      customerName: 'Sample customer',
    },
    field: L.fields.salesOut,
  },
] as const;

type Row = Record<string, unknown>;
let permissions: AuthorizationSnapshot;
let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : dispatch(call),
);
function dispatch(call: ApiCall): unknown {
  const handler = handlers[`${call.method} ${call.path}`];
  return handler ? handler(call) : notFound();
}
const getSession = vi.fn(async () => ({ data: null }));

async function renderAt(route: string) {
  permissions = admin;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/inspections' element={<InspectionsPage />}>
          <Route path='new' element={<InspectionNewPage />} />
          <Route path=':inspectionId' element={<InspectionDetailPage />} />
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

const inspectionOf = (scene: string, sourceId: string): Row => ({
  id: 'ins-new', docNo: 'JY-20261204-0001', inspectionDate: '2026-12-04',
  scene, sourceId, verdict: null, status: 'pending',
  purchaseOrder: null, workOrder: null, stockDoc: null,
  supplier: null, inspector: null, remark: '', createdAt: AT, updatedAt: AT,
  lines: [], files: [],
});

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  handlers = {
    'GET inspections': () => pageOf([]),
    'GET person-options': () => pageOf([]),
    'GET inspections/order-options': () => pageOf([]),
    'GET items/options': () => pageOf([ITEM]),
    ...Object.fromEntries(CASES.map((item) => [
      `GET ${item.path}`, () => pageOf([item.option]),
    ])),
  };
});

describe('三种场景的来源单据选择器', () => {
  for (const current of CASES) {
    it(`${current.scene}：按钮弹选择器，选中后存 id、显示单号，不是手输的文本框`, async () => {
      const user = userEvent.setup();
      let created: Row | undefined;
      handlers = {
        ...handlers,
        'POST inspections': (call) => {
          created = call.json as Row;
          return inspectionOf(current.scene, current.id);
        },
        'GET inspections/ins-new': () => inspectionOf(current.scene, current.id),
      };
      await renderAt(`/inspections/new?scene=${current.scene}`);

      // 断言 2：该位置是选择器入口，不是让手输 UUID 的文本框。
      const pickButton = await screen.findByRole(
        'button', { name: L.actions.pickSource }, WAIT,
      );
      expect(pickButton).toBeEnabled();
      expect(screen.queryByRole('textbox', { name: current.field })).toHaveValue('');

      await user.click(pickButton);
      expect(
        await screen.findByRole('columnheader', { name: L.fields.docNo }, WAIT),
      ).toBeVisible();
      await user.click(
        await screen.findByRole('button', {
          name: L.pickSource.replace('{{docNo}}', current.docNo),
        }, WAIT),
      );

      // 断言 1：用户看到的是单号，不是 UUID；表单里存的是 id。
      expect(await screen.findByDisplayValue(current.docNo, {}, WAIT)).toBeVisible();
      expect(screen.queryByDisplayValue(current.id)).not.toBeInTheDocument();

      fireEvent.change(
        await screen.findByRole('textbox', { name: L.fields.inspectionDate }, WAIT),
        { target: { value: '2026-12-04' } },
      );
      await user.click(
        await screen.findByRole('combobox', { name: L.fields.item }, WAIT),
      );
      await user.click(await screen.findByRole('option', { name: /ITEM-1/u }, WAIT));
      await user.click(
        await screen.findByRole('button', { name: L.actions.addLine }, WAIT),
      );
      await user.click(
        await screen.findByRole('button', { name: L.actions.save }, WAIT),
      );

      await waitFor(() => expect(created).toBeDefined(), WAIT);
      expect(created).toMatchObject({ scene: current.scene, sourceId: current.id });
      expect(created?.sourceId).not.toBe(current.docNo);
    });
  }
});
