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
import { screen } from '@testing-library/react';
import { type ReactElement } from 'react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import { LinesEditor } from '../../client/pages/orders/lines-editor.js';
import type { LineDraft } from '../../client/pages/orders/model.js';
import ReceivableReconDetailPage from '../../client/pages/receivable-recons/detail/index.js';
import PurchaseReturnsDetailPage from '../../client/pages/purchase-returns/detail.js';
import InspectionDetailPage from '../../client/pages/inspections/detail.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * 单据明细显示：单位编码要换成单位名称，裸 UUID 要换成可读值或破折号。
 * 固定 UUID 串是刻意选的 —— 就算页面同时画了名称和 id，not.toContain 也会红。
 */
const T = 15_000;
const WAIT = { timeout: T };
const UUID = '00000000-0000-4000-8000-000000000001';
const UUID2 = '00000000-0000-4000-8000-000000000002';
const AT = '2026-12-04T08:00:00.000Z';
const notFound = () => new Response(null, { status: 404 });
const pageOf = (...items: unknown[]) => ({
  items, total: items.length, page: 1, pageSize: 100,
});
const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id }, actions,
});
const restricted: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('receivableRecons', ['view']),
    grant('inspectionOrders', ['view']),
    grant('purchaseReturns', ['view']),
    grant('items', ['view']),
  ],
};

const ITEM = {
  id: 'i1', code: 'M0001', name: 'Sample Steel Sheet', spec: null,
  itemType: 'material', categoryCode: null, unitCode: 'KG', status: 'active',
};
const UNIT_PAGE = pageOf({ id: 'u1', code: 'KG', name: '千克' });
const CATEGORY_PAGE = pageOf({ id: 'c1', code: 'RM-M-PL', name: '板材' });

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

const dictionaries = {
  'GET units': () => UNIT_PAGE,
  'GET item-categories': () => CATEGORY_PAGE,
};

async function renderAt(
  routes: ReactElement,
  route: string,
  extra: Record<string, (call: ApiCall) => unknown> = {},
): Promise<ReturnType<typeof renderWithApp>> {
  permissions = restricted;
  handlers = {
    ...dictionaries,
    'GET items/options': () => pageOf(ITEM),
    ...extra,
  };
  return renderWithApp(
    <AuthenticationProvider>{routes}</AuthenticationProvider>,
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

const line: LineDraft = {
  key: 'l1', itemId: ITEM.id, qty: '10', price: '',
  deliveryDate: '', taxRate: '', taxExcludedPrice: '', note: '',
};

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
});

describe('单据明细里的单位显示名称', () => {
  it('订单明细编辑器把 unitCode 换成单位名称', async () => {
    await renderAt(
      <LinesEditor
        formId='f1'
        lines={[line]}
        errors={{}}
        items={[ITEM]}
        taxRateChoices={[]}
        disabled={false}
        onAddItems={() => undefined}
        onChange={() => undefined}
        onRemove={() => undefined}
      />,
      '/order',
    );

    expect((await screen.findAllByText('千克', {}, WAIT)).length).toBeGreaterThan(0);
    expect(screen.queryByText('KG')).toBeNull();
  });

  it('对账详情的单位列换名称，来源单显示单号而不是 UUID', async () => {
    const snapshot = {
      id: 'sl1', reconId: 'r1', side: 'out', sourceDocId: UUID,
      sourceDocNo: 'XS-20261204-0001', itemId: ITEM.id,
      item: { id: ITEM.id, code: ITEM.code, name: ITEM.name, spec: null, unitCode: 'KG' },
      qty: 5, taxRate: 13, taxIncludedPrice: 20, taxIncludedAmount: 100,
      settledAmount: 60, note: null,
    };
    const recon = {
      id: 'r1', docNo: 'YS-20261204-0001', reconDate: '2026-12-04',
      expectedPayDate: null, periodAmount: 500, status: 'draft',
      reconStatus: 'unsettled', reconciledIncomeAmount: 0, reconciledInvoiceAmount: 0,
      customer: null, supplier: null, contactName: null, phone: null,
      invoiceTypeCode: null, handler: null, projectCode: null, remark: '',
      confirmedAt: null, voidedAt: null, createdAt: AT, updatedAt: AT,
      snapshotLines: [snapshot], files: [],
    };
    const { container } = await renderAt(
      <Routes>
        <Route path='/receivable-recons/:receivableReconId' element={<ReceivableReconDetailPage />} />
      </Routes>,
      '/receivable-recons/r1',
      { 'GET receivable-recons/r1': () => recon },
    );

    expect((await screen.findAllByText(recon.docNo, {}, WAIT)).length).toBeGreaterThan(0);
    expect((await screen.findAllByText('千克', {}, WAIT)).length).toBeGreaterThan(0);
    expect((await screen.findAllByText(snapshot.sourceDocNo, {}, WAIT)).length).toBeGreaterThan(0);
    expect(container.textContent).not.toContain(UUID);
  });

  it('检验详情的单位列换名称，工序 UUID 不外泄', async () => {
    const lineRow = {
      id: 'il1', itemId: ITEM.id, item: ITEM, purchaseQty: 0,
      inspectionTypeCode: 'full', receivedQty: 8, inspectionQty: 8,
      qualifiedQty: 7, unqualifiedQty: 1, releasableQty: 7, returnQty: 1,
      samplingQty: 0, samplingQualifiedQty: 0, lossQty: 0, retainedQty: 0,
      note: null, workOrderOperationId: UUID2, sourceLineId: null,
    };
    const inspection = {
      id: 'ins1', docNo: 'JY-20261204-0001', inspectionDate: '2026-12-04',
      scene: 'iqc', sourceId: 'o1', verdict: 'pass', status: 'pending',
      purchaseOrder: null, workOrder: null, stockDoc: null,
      workOrderOperation: null, referencedBy: [], supplier: null,
      inspector: null, remark: '', createdAt: AT, updatedAt: AT,
      lines: [lineRow], files: [],
    };
    const { container } = await renderAt(
      <Routes>
        <Route path='/inspections/:inspectionId' element={<InspectionDetailPage />} />
      </Routes>,
      '/inspections/ins1',
      { 'GET inspections/ins1': () => inspection },
    );

    await screen.findByText(inspection.docNo, {}, WAIT);
    expect((await screen.findAllByText('千克', {}, WAIT)).length).toBeGreaterThan(0);
    expect(container.textContent).not.toContain(UUID2);
  });
});

describe('退货明细的仓库 UUID', () => {
  it('显示仓库名称，UUID 不出现在页面上', async () => {
    const doc = {
      id: 'r1', docNo: 'TH-20261204-0001', docType: 'purchase',
      sourceType: 'stock_doc', sourceId: 'sd1', status: 'draft',
      partner: { id: 'p1', code: 'SUP1', name: 'Sample Supplier' },
      handler: null,
      warehouse: { id: UUID, name: 'Main Warehouse' },
      remark: '', createdAt: AT, updatedAt: AT,
      lines: [{
        id: 'rl1', sourceLineId: 'sl1', itemId: ITEM.id,
        warehouseId: UUID, warehouse: { id: UUID, name: 'Main Warehouse' },
        batchNo: 'B1', qty: 10, returnQty: 3, remainQty: 7, note: null,
        item: ITEM,
      }],
      files: [],
    };
    const { container } = await renderAt(
      <Routes>
        <Route path='/purchase-returns/:returnId' element={<PurchaseReturnsDetailPage />} />
      </Routes>,
      '/purchase-returns/r1',
      { 'GET purchase-returns/r1': () => doc },
    );

    await screen.findByText(doc.docNo, {}, WAIT);
    expect(await screen.findAllByText('Main Warehouse', {}, WAIT).then((rows) => rows.length > 0)).toBe(true);
    expect(container.textContent).not.toContain(UUID);
  });
});
