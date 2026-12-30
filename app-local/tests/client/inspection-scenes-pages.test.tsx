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
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import InspectionsPage from '../../client/pages/inspections/index.js';
import InspectionNewPage from '../../client/pages/inspections/new.js';
import InspectionDetailPage from '../../client/pages/inspections/detail.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-070 加片二页面片：一张检验表承接 IQC / IPQC / FQC 三种场景。
 * 假接口字段形状按 server/routes/iqc-schemas.ts 与其 zod 响应写，不比真服务端宽松。
 */
const T = 15_000;
const WAIT = { timeout: T };
const AT = '2026-11-29T10:00:00.000Z';
const notFound = () => new Response(null, { status: 404 });
const pageOf = <T,>(items: readonly T[]) => ({
  items: [...items], total: items.length, page: 1, pageSize: 20,
});
/** 从词条对象里按点分路径取字；键还没落盘时返回键本身，不会让测试编译失败。 */
const text = (key: string): string =>
  String(
    key.split('.').reduce(
      (acc: unknown, part) =>
        acc && typeof acc === 'object'
          ? (acc as Record<string, unknown>)[part]
          : undefined,
      enUS as unknown,
    ) ?? key,
  );

const item = {
  id: 'item1', code: 'ITEM-1', name: 'Sample product', spec: null, unitCode: 'PCS',
};
const iqc = {
  id: 'ins-iqc', docNo: 'JY-IQC-0001', inspectionDate: '2026-11-29',
  scene: 'iqc', sourceId: 'po1', verdict: null, status: 'passed',
  purchaseOrder: { id: 'po1', orderNo: 'PO-0001', orderDate: '2026-11-28' },
  workOrder: null, stockDoc: null,
  supplier: { id: 's1', code: 'S01', name: 'Sample supplier' },
  inspector: { userId: 'u1', name: 'Sample inspector' },
  remark: '', createdAt: AT, updatedAt: AT,
};
const ipqc = {
  id: 'ins-ipqc', docNo: 'JY-IPQC-0001', inspectionDate: '2026-11-29',
  scene: 'ipqc', sourceId: 'wo1', verdict: 'pass', status: 'passed',
  purchaseOrder: null,
  workOrder: { id: 'wo1', docNo: 'GD-0001', status: 'online' },
  stockDoc: null,
  supplier: null, inspector: { userId: 'u1', name: 'Sample inspector' },
  remark: '', createdAt: AT, updatedAt: AT,
};
const fqc = {
  id: 'ins-fqc', docNo: 'JY-FQC-0001', inspectionDate: '2026-11-29',
  scene: 'fqc', sourceId: 'sd1', verdict: 'pass', status: 'passed',
  purchaseOrder: null, workOrder: null,
  stockDoc: { id: 'sd1', docNo: 'RK-0001', status: 'posted' },
  supplier: null, inspector: null, remark: '', createdAt: AT, updatedAt: AT,
};
const line = (extra: Record<string, unknown> = {}) => ({
  id: 'il1', itemId: 'item1', item, purchaseQty: 0,
  inspectionTypeCode: 'full', receivedQty: 8, inspectionQty: 8, qualifiedQty: 7,
  unqualifiedQty: 1, releasableQty: 7, returnQty: 1, samplingQty: 0,
  samplingQualifiedQty: 0, lossQty: 0, retainedQty: 0, note: null,
  workOrderOperationId: null, sourceLineId: null, ...extra,
});

const unrestricted: AuthorizationSnapshot = { unrestricted: true, permissions: [] };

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

const listCalls = (): ApiCall[] =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.method === 'GET' && call.path === 'inspections');

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  handlers = {
    'GET inspections': () => pageOf([iqc, ipqc]),
    'GET inspections/order-options': () => pageOf([]),
    'GET person-options': () => pageOf([]),
    'GET inspections/ins-ipqc': () => ({
      ...ipqc, verdict: 'fail',
      lines: [line({ workOrderOperationId: 'woop-9' })], files: [],
    }),
    'GET inspections/ins-fqc': () => ({
      ...fqc, lines: [line({ sourceLineId: 'sdl-9' })], files: [],
    }),
  };
});

describe('检验单列表场景筛选', () => {
  it('三种场景都在列表里可见，筛 IPQC 时只把 scene=ipqc 发给服务端', async () => {
    const user = userEvent.setup();
    await renderAt('/inspections', unrestricted);

    expect(await screen.findByText(iqc.docNo, {}, WAIT)).toBeVisible();
    expect(screen.getByText(ipqc.docNo)).toBeVisible();
    expect(screen.getAllByText(text('inspections.scene.iqc')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(text('inspections.scene.ipqc')).length).toBeGreaterThan(0);

    await user.click(
      await screen.findByRole('button', { name: text('erp.list.filters') }, WAIT),
    );
    await user.click(
      await screen.findByRole('combobox', { name: text('inspections.filters.scene') }, WAIT),
    );
    await user.click(await screen.findByRole('option', { name: 'IPQC' }, WAIT));

    await vi.waitFor(
      () => expect(listCalls().at(-1)?.query?.scene).toBe('ipqc'),
      WAIT,
    );
    expect(listCalls().at(-1)?.query?.pageSize).toBe('20');
  });
});

describe('检验单详情场景与挂点', () => {
  it('IPQC 详情显示工单号、工序与不通过判定', async () => {
    await renderAt('/inspections/ins-ipqc', unrestricted);

    expect(await screen.findByText('GD-0001', {}, WAIT)).toBeVisible();
    expect(screen.getByText('woop-9')).toBeVisible();
    expect(screen.getAllByText(text('inspections.scene.ipqc')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(text('inspections.verdict.fail')).length).toBeGreaterThan(0);
  });

  it('FQC 详情显示来源完工入库单号，不绕路拼不存在的引用清单', async () => {
    await renderAt('/inspections/ins-fqc', unrestricted);

    expect(await screen.findByText('RK-0001', {}, WAIT)).toBeVisible();
    expect(screen.getAllByText(text('inspections.scene.fqc')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(text('inspections.verdict.pass')).length).toBeGreaterThan(0);
  });

  it('存量 IQC 详情没有场景与挂点字段时照常打开', async () => {
    handlers = {
      ...handlers,
      'GET inspections/ins-iqc': () => ({
        ...iqc, lines: [line()], files: [],
      }),
    };
    await renderAt('/inspections/ins-iqc', unrestricted);
    expect(await screen.findByText('PO-0001', {}, WAIT)).toBeVisible();
  });

  it('回读检验损耗与留样数量（RS-IQC-003 详情原样回读）', async () => {
    handlers = {
      ...handlers,
      'GET inspections/ins-iqc': () => ({
        ...iqc, lines: [line({ lossQty: 1, retainedQty: 0.5 })], files: [],
      }),
    };
    await renderAt('/inspections/ins-iqc', unrestricted);

    // 先等到明细表真的渲染出来，再断言两列表头与带值单元格。
    expect(
      await screen.findByRole(
        'columnheader',
        { name: text('inspections.fields.lossQty') },
        WAIT,
      ),
    ).toBeVisible();
    expect(
      screen.getByRole('columnheader', {
        name: text('inspections.fields.retainedQty'),
      }),
    ).toBeVisible();
    expect(screen.getByTestId('detail-loss-0')).toHaveTextContent('1');
    expect(screen.getByTestId('detail-retained-0')).toHaveTextContent('0.5');
  });
});

describe('G02 手机检验单详情明细卡保留全部数量列与标签', () => {
  afterEach(() => vi.unstubAllGlobals());

  const quantityPairs = [
    ['purchaseQty', '12'],
    ['receivedQty', '11'],
    ['inspectionQty', '10'],
    ['qualifiedQty', '9'],
    ['unqualifiedQty', '1'],
    ['returnQty', '1'],
    ['samplingQty', '2'],
    ['samplingQualifiedQty', '2'],
    ['lossQty', '0.5'],
    ['retainedQty', '0.25'],
    ['releasableQty', '9'],
  ] as const;
  const fullLine = (extra: Record<string, unknown> = {}) => line({
    purchaseQty: 12,
    receivedQty: 11,
    inspectionQty: 10,
    qualifiedQty: 9,
    unqualifiedQty: 1,
    releasableQty: 9,
    returnQty: 1,
    samplingQty: 2,
    samplingQualifiedQty: 2,
    lossQty: 0.5,
    retainedQty: 0.25,
    ...extra,
  });

  it('手机口径下 11 个数量列都带列名且值可见', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    handlers = {
      ...handlers,
      'GET inspections/ins-iqc': () => ({
        ...iqc, lines: [fullLine()], files: [],
      }),
    };
    const view = await renderAt('/inspections/ins-iqc', unrestricted);
    expect(await screen.findByText('JY-IQC-0001', {}, WAIT)).toBeVisible();
    await waitFor(
      () => expect(view.container.querySelector('[data-slot="data-table-card-body"]')).not.toBeNull(),
      WAIT,
    );
    const card = view.container.querySelector('[data-slot="data-table-card-body"]') as HTMLElement;
    for (const [key, value] of quantityPairs) {
      const term = within(card).getByText(text(`inspections.fields.${key}`));
      expect(term.parentElement).toHaveTextContent(value);
    }
  });

  it('桌面口径下明细表格仍显示全部数量列', async () => {
    handlers = {
      ...handlers,
      'GET inspections/ins-iqc': () => ({
        ...iqc, lines: [fullLine()], files: [],
      }),
    };
    await renderAt('/inspections/ins-iqc', unrestricted);
    expect(await screen.findByText('JY-IQC-0001', {}, WAIT)).toBeVisible();
    for (const [key] of quantityPairs) {
      expect(await screen.findByRole(
        'columnheader', { name: text(`inspections.fields.${key}`) }, WAIT,
      )).toBeVisible();
    }
  });
});
