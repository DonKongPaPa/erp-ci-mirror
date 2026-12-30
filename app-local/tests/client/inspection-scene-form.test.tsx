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
 * R-117 界面补片：新建页的场景下拉与按场景切换的上游字段，OQC 详情的销售出库单挂点。
 * 假接口形状按 server/routes/iqc-schemas.ts 与其 zod 响应写，不比真服务端宽松。
 */
const T = 15_000;
const WAIT = { timeout: T };
const AT = '2026-12-04T10:00:00.000Z';
const notFound = () => new Response(null, { status: 404 });
const pageOf = <T,>(items: readonly T[]) => ({
  items: [...items], total: items.length, page: 1, pageSize: 20,
});
const admin: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
/** 新词条还没落盘时返回键本身，测试不会因类型缺键而编译失败。 */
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

const oqc = {
  id: 'ins-oqc', docNo: 'JY-OQC-0001', inspectionDate: '2026-12-04',
  scene: 'oqc', sourceId: 'out-1', verdict: null, status: 'pending',
  purchaseOrder: null,
  workOrder: null,
  stockDoc: { id: 'out-1', docNo: 'CK-20261204-0001', status: 'posted' },
  supplier: null, inspector: null, remark: '', createdAt: AT, updatedAt: AT,
};
const line = {
  id: 'il1', itemId: 'item1',
  item: { id: 'item1', code: 'ITEM-1', name: 'Sample product', spec: null, unitCode: 'PCS' },
  purchaseQty: 0, inspectionTypeCode: 'full', receivedQty: 2, inspectionQty: 2,
  qualifiedQty: 2, unqualifiedQty: 0, releasableQty: 2, returnQty: 0,
  samplingQty: 0, samplingQualifiedQty: 0, lossQty: 0, retainedQty: 0, note: null,
  workOrderOperationId: null, sourceLineId: null,
};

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

const postCalls = (): ApiCall[] =>
  api.mock.calls.map(([call]) => call).filter(
    (call) => call.method === 'POST' && call.path === 'inspections',
  );

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  handlers = {
    'GET inspections': () => pageOf([]),
    'GET person-options': () => pageOf([]),
    'GET inspections/order-options': () => pageOf([]),
    'GET items/options': () => pageOf([]),
    'GET inspections/ins-oqc': () => ({ ...oqc, lines: [line], files: [] }),
  };
});

describe('R028-02 检验员下拉', () => {
  it('先输入再搜索：输入前不发请求，请求带 q', async () => {
    const user = userEvent.setup();
    await renderAt('/inspections/new?scene=free');
    const combo = await screen.findByRole(
      'combobox',
      { name: enUS.inspections.fields.inspector },
      WAIT,
    );
    const personCalls = (): { query?: Record<string, unknown> }[] =>
      api.mock.calls
        .map(([call]) => call as ApiCall)
        .filter((call) => call.path === 'person-options');
    await user.click(combo);
    expect(personCalls()).toHaveLength(0);
    await user.type(
      await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
      'Insp',
    );
    await waitFor(
      () => expect(personCalls().at(-1)?.query?.q).toBe('Insp'),
      WAIT,
    );
  });
});

describe('R-117 新建检验单的场景下拉', () => {
  it('五种场景齐全，?scene=free 预选并且不再要求采购单号', async () => {
    const user = userEvent.setup();
    await renderAt('/inspections/new?scene=free');

    const combobox = await screen.findByRole(
      'combobox', { name: enUS.inspections.fields.scene }, WAIT,
    );
    await user.click(combobox);
    for (const scene of ['iqc', 'ipqc', 'fqc', 'oqc', 'free']) {
      expect(
        await screen.findByRole('option', {
          name: enUS.inspections.scene[scene as keyof typeof enUS.inspections.scene],
        }, WAIT),
      ).toBeVisible();
    }
    expect(combobox).toHaveTextContent(enUS.inspections.scene.free);
    expect(screen.queryByLabelText(new RegExp(enUS.inspections.fields.purchaseOrder, 'u')))
      .not.toBeInTheDocument();
  });

  it('选 OQC 时要求销售出库单，未填时给出校验提示', async () => {
    const user = userEvent.setup();
    await renderAt('/inspections/new?scene=oqc');

    const source = await screen.findByRole(
      'textbox', { name: text('inspections.fields.salesOut') }, WAIT,
    );
    expect(source).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: enUS.inspections.actions.save }),
    );
    expect(await screen.findByText(text('inspections.errors.sourceRequired'), {}, WAIT))
      .toBeVisible();
    expect(postCalls()).toHaveLength(0);
  });

  it('选 free 后提交的 body 带 scene=free 且不带 purchaseOrderId', async () => {
    await renderAt('/inspections/new?scene=free');
    const combobox = await screen.findByRole(
      'combobox', { name: enUS.inspections.fields.scene }, WAIT,
    );
    expect(combobox).toHaveTextContent(enUS.inspections.scene.free);
    // 纯逻辑断言：表单的提交体由 model 统一构造，场景决定上游字段是否出现。
    const { createInputOf, emptyInspectionForm } = await import(
      '../../client/pages/inspections/model.js'
    );
    const input = createInputOf({
      ...emptyInspectionForm('free'),
      lines: [{
        key: 'line-1', itemId: 'item1', itemLabel: 'ITEM-1 Sample product',
        unitCode: 'PCS', purchaseQty: '0', inspectionTypeCode: 'full',
        receivedQty: '2', inspectionQty: '2', qualifiedQty: '2',
        samplingQty: '0', samplingQualifiedQty: '0', lossQty: '0',
        retainedQty: '0', note: '',
      }],
    });
    expect(input.scene).toBe('free');
    expect(input).not.toHaveProperty('purchaseOrderId');
    expect(input).not.toHaveProperty('sourceId');
  });
});

describe('R-117 OQC 详情的挂点', () => {
  it('显示挂的销售出库单号，且链接指向出库单详情', async () => {
    await renderAt('/inspections/ins-oqc');
    const link = await screen.findByRole('link', {
      name: oqc.stockDoc.docNo,
    }, WAIT);
    expect(link).toHaveAttribute('href', expect.stringContaining('/outbound-orders/out-1'));
  });
});

describe('r9 片 B 检验单校验定位', () => {
  it('保存被拦：滚到第一个出错字段并聚焦、标 aria-invalid；补齐日期后旧错清除', async () => {
    const scroll = vi.fn();
    const proto = HTMLElement.prototype as { scrollIntoView?: unknown };
    const previous = proto.scrollIntoView;
    proto.scrollIntoView = scroll;
    try {
      const user = userEvent.setup();
      await renderAt('/inspections/new?scene=free');
      const date = await screen.findByLabelText(
        new RegExp(enUS.inspections.fields.inspectionDate, 'u'),
        {},
        WAIT,
      );
      fireEvent.change(date, { target: { value: '' } });
      await user.click(
        await screen.findByRole(
          'button',
          { name: enUS.inspections.actions.save },
          WAIT,
        ),
      );
      const message = enUS.inspections.errors.dateRequired;
      await screen.findByText(message, {}, WAIT);
      await waitFor(() => {
        expect(date).toHaveFocus();
        expect(date).toHaveAttribute('aria-invalid', 'true');
        const described = (date.getAttribute('aria-describedby') ?? '')
          .split(/\s+/u)
          .filter(Boolean);
        expect(
          described.some((id) =>
            document.getElementById(id)?.textContent?.includes(message),
          ),
        ).toBe(true);
        expect(scroll).toHaveBeenCalledWith(
          expect.objectContaining({ block: 'center' }),
        );
      }, WAIT);
      expect(postCalls()).toHaveLength(0);

      fireEvent.change(date, { target: { value: '2026-12-04' } });
      await waitFor(() => {
        expect(screen.queryByText(message)).not.toBeInTheDocument();
        expect(date).not.toHaveAttribute('aria-invalid', 'true');
      }, WAIT);
    } finally {
      if (previous === undefined) delete proto.scrollIntoView;
      else proto.scrollIntoView = previous;
    }
  });
});
