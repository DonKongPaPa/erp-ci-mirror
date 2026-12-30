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
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useApprovedCorrections } from '../../client/components/erp/correction-data.js';
import type { DetailField } from '../../client/components/erp/detail.js';
import { DocumentPage } from '../../client/components/erp/document.js';
import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';
import DocumentCorrectionsPage from '../../client/pages/document-corrections/list.js';
import DocumentCorrectionDetailPage from '../../client/pages/document-corrections/detail.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-080 一期第二片页面片：真实页面、真实 hook 与路由，只把 HTTP 换成假接口。
 * 假接口的字段逐项照设计：列表 `{items,total,page,pageSize}`，申请行是数据模型那十五列
 * 加「只回标识加姓名」的 applicant，详情多回 approvalStatus。测试里全是编造的人与单号。
 */
const T = 15_000;
const WAIT = { timeout: T };
const CREATED = '2026-11-28T08:00:00.000Z';

const full: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'documentCorrections' },
      actions: ['request', 'view', 'review'],
    },
  ],
};
const viewOnly: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'documentCorrections' },
      actions: ['view'],
    },
  ],
};

/** 字段严格照数据模型；不塞邮箱、手机、部门，也不塞设计没列的键。 */
const approved = {
  id: 'c1',
  docType: 'purchaseOrders',
  docId: 'o1',
  docNo: 'PO-1',
  reason: '数量填错，按审批通过的数量更正',
  details: [
    { field: 'remark', before: 'OldText', after: 'NewText' },
    { field: 'password', changed: true },
  ],
  status: 'approved',
  approvalId: 'a1',
  approvalStatus: 'approved',
  requestedByUserId: 'u1',
  requestId: 'req-1',
  createdAt: CREATED,
  decidedAt: CREATED,
  appliedAt: CREATED,
  applicant: { userId: 'u1', name: 'Sample Applicant' },
};
const legacyApproved = {
  ...approved,
  id: 'c-legacy',
  appliedAt: null,
};
const requested = {
  ...approved,
  id: 'c2',
  status: 'requested',
  approvalId: 'a2',
  approvalStatus: 'submitted',
  appliedAt: null,
};

/** 申请更正的选择项：标签给人看，原始值自动带进「改前」。 */
const correctionFields: readonly DetailField[] = [
  {
    label: 'Remark',
    value: 'OldText',
    fieldKey: 'remark',
    fieldType: 'text',
    rawValue: 'OldText',
  },
];

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

function LocationProbe(): ReactElement {
  const { pathname, search } = useLocation();
  return (
    <>
      <span data-testid='location'>{pathname}</span>
      <span data-testid='search'>{search}</span>
    </>
  );
}

async function renderAt(
  route: string,
  grants: AuthorizationSnapshot,
  resource = enUS,
) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route
          path='/doc'
          element={
            <DocumentPage
              title='PO-1'
              correction={{
                docType: 'purchaseOrders',
                docId: 'o1',
                status: 'ordered',
                editable: false,
                fields: correctionFields,
              }}
            >
              <p>body content</p>
            </DocumentPage>
          }
        />
        <Route
          path='/doc-editable'
          element={
            <DocumentPage
              title='PO-2'
              correction={{
                docType: 'purchaseOrders',
                docId: 'o2',
                status: 'ordered',
                editable: true,
                fields: correctionFields,
              }}
            >
              <p>body content</p>
            </DocumentPage>
          }
        />
        <Route
          path='/doc-no-fields'
          element={
            <DocumentPage
              title='PO-3'
              correction={{
                docType: 'purchaseOrders',
                docId: 'o3',
                status: 'ordered',
                editable: false,
              }}
            >
              <p>body content</p>
            </DocumentPage>
          }
        />
        <Route
          path='/doc-status'
          element={
            <DocumentPage
              title='PO-4'
              correction={{
                docType: 'purchaseOrders',
                docId: 'o4',
                status: 'cancelled',
                editable: false,
                fields: correctionFields,
              }}
            >
              <p>body content</p>
            </DocumentPage>
          }
        />
        <Route
          path='/doc-unsupported'
          element={
            <DocumentPage
              title='QT-1'
              correction={{
                docType: 'quotations',
                docId: 'q1',
                status: 'confirmed',
                editable: false,
                fields: correctionFields,
              }}
            >
              <p>body content</p>
            </DocumentPage>
          }
        />
        <Route
          path='/doc-empty'
          element={
            <>
              <CorrectionReadyProbe docId='o1' />
              <DocumentPage
                title='PO-1'
                correction={{
                  docType: 'purchaseOrders',
                  docId: 'o1',
                  status: 'ordered',
                  editable: true,
                  fields: correctionFields,
                }}
              >
                <p>body content</p>
              </DocumentPage>
            </>
          }
        />
        <Route path='/document-corrections' element={<DocumentCorrectionsPage />} />
        <Route
          path='/document-corrections/:id'
          element={<DocumentCorrectionDetailPage />}
        />
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: resource },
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

/** 和页面共用一次取数的同一路径；只给测试一个「数据已到」的稳定信号。 */
function CorrectionReadyProbe({ docId }: { readonly docId: string }): ReactElement {
  const { list } = useApprovedCorrections('purchaseOrders', docId);
  return <span data-testid='correction-loaded'>{list.data === undefined ? 'pending' : 'ready'}</span>;
}

function callsTo(path: string): ApiCall[] {
  return api.mock.calls.map(([call]) => call).filter((call) => call.path === path);
}

function postCalls(): ApiCall[] {
  return callsTo('document-corrections').filter((call) => call.method === 'POST');
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = () => new Response(null, { status: 404 });
});

describe('发起更正对话框 (R-080)', () => {
  it('没有 request 权限时不显示「申请更正」', async () => {
    await renderAt('/doc', viewOnly);
    expect(await screen.findByText('body content', {}, WAIT)).toBeVisible();
    expect(
      screen.queryByTestId('correction-request-button'),
    ).not.toBeInTheDocument();
  });

  it('单据还能直接改时不显示按钮', async () => {
    await renderAt('/doc-editable', full);
    expect(await screen.findByText('body content', {}, WAIT)).toBeVisible();
    expect(
      screen.queryByTestId('correction-request-button'),
    ).not.toBeInTheDocument();
  });

  it('没有可更正字段时不显示按钮（没传 fields 的页面自然收口）', async () => {
    await renderAt('/doc-no-fields', full);
    expect(await screen.findByText('body content', {}, WAIT)).toBeVisible();
    expect(
      screen.queryByTestId('correction-request-button'),
    ).not.toBeInTheDocument();
  });

  it('状态不在白名单时不显示按钮', async () => {
    await renderAt('/doc-status', full);
    expect(await screen.findByText('body content', {}, WAIT)).toBeVisible();
    expect(
      screen.queryByTestId('correction-request-button'),
    ).not.toBeInTheDocument();
  });

  it('不支持的单据类型即使有字段与权限也不显示按钮', async () => {
    await renderAt('/doc-unsupported', full);
    expect(await screen.findByText('body content', {}, WAIT)).toBeVisible();
    expect(
      screen.queryByTestId('correction-request-button'),
    ).not.toBeInTheDocument();
  });

  it('空原因或没有明细都不能提交，合法提交体只有四类键', async () => {
    answer = (call) =>
      call.path === 'document-corrections' && call.method === 'POST'
        ? { data: {} }
        : new Response(null, { status: 404 });
    await renderAt('/doc', full);
    const user = userEvent.setup();
    await user.click(
      await screen.findByTestId('correction-request-button', {}, WAIT),
    );
    const dialog = await screen.findByRole('dialog', {}, WAIT);

    const submit = within(dialog).getByRole('button', {
      name: enUS.documentCorrections.request.submit,
    });
    await user.click(submit);
    expect(
      await within(dialog).findByText(
        enUS.documentCorrections.request.reasonRequired,
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(postCalls()).toHaveLength(0);

    await user.type(
      within(dialog).getByRole('textbox', {
        name: enUS.documentCorrections.fields.reason,
      }),
      '数量填错',
    );
    await user.click(submit);
    expect(
      await within(dialog).findByText(
        enUS.documentCorrections.request.detailFieldRequired,
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(postCalls()).toHaveLength(0);

    await user.click(
      within(dialog).getByRole('combobox', {
        name: enUS.documentCorrections.request.field,
      }),
    );
    await user.click(
      await screen.findByRole('option', { name: 'Remark' }, WAIT),
    );
    // 「改前」由选中的字段自动带出，不再手填。
    expect(
      await within(dialog).findByLabelText(enUS.documentCorrections.request.before),
    ).toHaveValue('OldText');
    await user.type(
      within(dialog).getByRole('textbox', {
        name: enUS.documentCorrections.request.after,
      }),
      'NewText',
    );
    await user.click(submit);

    await waitFor(
      () =>
        expect(postCalls()).toContainEqual(
          expect.objectContaining({
            method: 'POST',
            json: {
              docType: 'purchaseOrders',
              docId: 'o1',
              reason: '数量填错',
              details: [{ field: 'remark', before: 'OldText', after: 'NewText' }],
            },
          }),
        ),
      WAIT,
    );
  });
});

describe('单据详情的更正标注 (R-080)', () => {
  beforeEach(() => {
    answer = (call) =>
      call.path === 'document-corrections' && call.method === 'GET'
        ? { items: [approved], total: 1, page: 1, pageSize: 20 }
        : new Response(null, { status: 404 });
  });

  it('有已通过的更正才出「更」，页签显示姓名、原因与「已修改」，不露邮箱手机', async () => {
    await renderAt('/doc', full);
    const badge = await screen.findByTestId('correction-badge', {}, WAIT);
    expect(badge).toHaveTextContent(enUS.documentCorrections.badge);
    expect(badge).toHaveAttribute(
      'title',
      expect.stringContaining('数量填错'),
    );
    expect(badge).toHaveAttribute('title', expect.stringContaining('a1'));

    const tab = await screen.findByRole(
      'tab',
      { name: enUS.documentCorrections.records.tab },
      WAIT,
    );
    expect(tab).toBeVisible();
    expect(await screen.findByText('Sample Applicant', {}, WAIT)).toBeVisible();
    expect(screen.getByText('u1')).toBeVisible();
    expect(screen.getByText(/OldText.*NewText/u)).toBeVisible();
    expect(
      screen.getByText(new RegExp(enUS.documentCorrections.changed, 'u')),
    ).toBeVisible();
    expect(screen.getByText(enUS.documentCorrections.records.applied)).toBeVisible();
    expect(document.body.textContent).not.toMatch(/@/u);
    expect(document.body.textContent).not.toMatch(/1[3-9]\d{9}/u);
  });

  it('appliedAt 为空的旧记录显示「仅记录，未改单据」', async () => {
    answer = (call) =>
      call.path === 'document-corrections' && call.method === 'GET'
        ? { items: [legacyApproved], total: 1, page: 1, pageSize: 20 }
        : new Response(null, { status: 404 });
    await renderAt('/doc', full);
    expect(
      await screen.findByText(enUS.documentCorrections.records.recordOnly, {}, WAIT),
    ).toBeVisible();
    expect(
      screen.queryByText(enUS.documentCorrections.records.applied),
    ).not.toBeInTheDocument();
  });

  it('单据详情同时列出当前用户的在途申请（申请中 + 撤回申请），已通过仍显示已回写', async () => {
    getSession.mockImplementation(async () => ({
      data: { user: { id: 'u1' }, session: { id: 's1' } },
    }));
    const mineRequested = {
      ...requested,
      reason: '待批的更正原因',
      applicant: { userId: 'u1', name: 'Sample Applicant' },
    };
    const otherRequested = {
      ...requested,
      id: 'c3',
      reason: '别人的在途更正',
      requestedByUserId: 'u2',
      applicant: { userId: 'u2', name: 'Other Applicant' },
    };
    answer = (call) => {
      if (call.path === 'document-corrections' && call.method === 'GET') {
        if (call.query?.status === 'requested')
          return {
            items: [mineRequested, otherRequested],
            total: 2,
            page: 1,
            pageSize: 100,
          };
        if (call.query?.status === 'approved')
          return { items: [approved], total: 1, page: 1, pageSize: 100 };
      }
      if (
        call.path === 'document-corrections/c2/withdraw' &&
        call.method === 'POST'
      )
        return { data: { ...mineRequested, status: 'withdrawn' } };
      return new Response(null, { status: 404 });
    };
    await renderAt('/doc', full, zhCN);

    expect(
      await screen.findByTestId('correction-in-flight-status', {}, WAIT),
    ).toHaveTextContent(zhCN.documentCorrections.status.requested);
    expect(screen.getByText('待批的更正原因')).toBeVisible();
    expect(screen.queryByText('别人的在途更正')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('correction-in-flight-status')).toHaveLength(1);
    expect(screen.getByTestId('correction-applied')).toHaveTextContent(
      zhCN.documentCorrections.records.applied,
    );

    const user = userEvent.setup();
    const button = await screen.findByTestId(
      'correction-withdraw-button',
      {},
      WAIT,
    );
    await user.click(button);
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    await user.type(
      within(dialog).getByTestId('void-reason-input'),
      '填错了，撤回',
    );
    await user.click(within(dialog).getByTestId('void-reason-confirm'));
    await waitFor(
      () =>
        expect(callsTo('document-corrections/c2/withdraw')).toContainEqual(
          expect.objectContaining({
            method: 'POST',
            json: { reason: '填错了，撤回' },
          }),
        ),
      WAIT,
    );
  });

  it('草稿态没有已通过的更正时，「更正记录」整块不渲染（连空表都不留）', async () => {
    answer = (call) =>
      call.path === 'document-corrections'
        ? { items: [], total: 0, page: 1, pageSize: 20 }
        : new Response(null, { status: 404 });
    await renderAt('/doc-empty', full);
    // 先等到共用的那次取数真的回来，再断言「不存在」，否则空断言恒真。
    const probe = await screen.findByTestId('correction-loaded', {}, WAIT);
    await waitFor(() => expect(probe).toHaveTextContent('ready'), WAIT);
    expect(screen.getByText('body content')).toBeVisible();
    expect(screen.queryByTestId('correction-records')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('tab', { name: enUS.documentCorrections.records.tab }),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId('correction-badge')).not.toBeInTheDocument();
    expect(screen.queryByText(enUS.documentCorrections.records.empty)).not.toBeInTheDocument();
  });
});

describe('更正申请列表与详情 (R-080)', () => {
  beforeEach(() => {
    answer = (call) => {
      if (call.path === 'document-corrections' && call.method === 'GET')
        return {
          items: [call.query?.status === 'requested' ? requested : approved],
          total: 1,
          page: 1,
          pageSize: 20,
        };
      if (call.path === 'document-corrections/c1')
        return {
          data: {
            ...approved,
            approvalStatus: 'processing',
          },
        };
      return new Response(null, { status: 404 });
    };
  });

  it('两个页签各取各的数据，状态徽标与详情链接齐全', async () => {
    await renderAt('/document-corrections?tab=pending', full);
    const link = await screen.findByTestId('correction-link', {}, WAIT);
    expect(link).toHaveTextContent('PO-1');
    expect(callsTo('document-corrections')).toContainEqual(
      expect.objectContaining({
        method: 'GET',
        query: expect.objectContaining({ status: 'requested', page: '1' }),
      }),
    );
    expect(
      screen.getByText(enUS.documentCorrections.status.requested),
    ).toBeVisible();

    await userEvent.click(
      screen.getByRole('tab', {
        name: enUS.documentCorrections.scope.submitted,
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('search')).toHaveTextContent('tab=submitted'),
    );
    await waitFor(
      () =>
        expect(
          callsTo('document-corrections').some(
            (call) => call.query?.status === undefined,
          ),
        ).toBe(true),
      WAIT,
    );
    expect(
      screen.getByText(enUS.documentCorrections.status.approved),
    ).toBeVisible();
  });

  it('点进详情看原因明细、审批摘要，跳原单据与审批页，且不露邮箱手机', async () => {
    await renderAt('/document-corrections/c1', full);
    const panel = await screen.findByTestId('correction-detail', {}, WAIT);
    await waitFor(() => expect(panel).not.toHaveAttribute('aria-busy'));
    expect(screen.getByText(approved.reason)).toBeVisible();
    expect(screen.getByText(enUS.documentCorrections.records.applied)).toBeVisible();
    expect(screen.getByText(/OldText.*NewText/u)).toBeVisible();
    expect(screen.getByText('a1')).toBeVisible();
    expect(screen.getByText('processing')).toBeVisible();
    expect(screen.getByTestId('correction-open-doc')).toHaveAttribute(
      'href',
      '/purchase-orders/o1',
    );
    expect(screen.getByTestId('correction-open-approval')).toHaveAttribute(
      'href',
      '/approvals/a1',
    );
    expect(document.body.textContent).not.toMatch(/@/u);
    expect(document.body.textContent).not.toMatch(/1[3-9]\d{9}/u);
  });

  it('读不到时给中文提示，不端出服务端的英文原句', async () => {
    answer = (call) =>
      call.path === 'document-corrections/missing'
        ? Response.json(
            {
              error: {
                reason: 'CORRECTION_NOT_FOUND',
                message: 'The requested record was not found.',
              },
            },
            { status: 404 },
          )
        : new Response(null, { status: 404 });
    await renderAt('/document-corrections/missing', full, zhCN);
    expect(
      await screen.findByText(zhCN.erp.errors.notFound, {}, WAIT),
    ).toBeVisible();
    expect(document.body.textContent).not.toContain(
      'The requested record was not found.',
    );
  });

  it('申请人自己的未处理更正显示「撤回申请」并发送 POST withdraw', async () => {
    getSession.mockImplementation(async () => ({
      data: { user: { id: 'u1' }, session: { id: 's1' } },
    }));
    answer = (call) => {
      if (call.path === 'document-corrections' && call.method === 'GET')
        return { items: [requested], total: 1, page: 1, pageSize: 20 };
      if (call.path === 'document-corrections/c2/withdraw' && call.method === 'POST')
        return { data: { ...requested, status: 'withdrawn' } };
      return new Response(null, { status: 404 });
    };
    await renderAt('/document-corrections?tab=submitted', full);
    const user = userEvent.setup();
    const button = await screen.findByTestId('correction-withdraw-button', {}, WAIT);
    await user.click(button);
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    const input = within(dialog).getByTestId('void-reason-input');
    await user.type(input, '填错了，撤回');
    await user.click(within(dialog).getByTestId('void-reason-confirm'));
    await waitFor(
      () =>
        expect(callsTo('document-corrections/c2/withdraw')).toContainEqual(
          expect.objectContaining({
            method: 'POST',
            json: { reason: '填错了，撤回' },
          }),
        ),
      WAIT,
    );
  });

  it('不是本人提交或审批已有人处理时，不显示「撤回申请」', async () => {
    getSession.mockImplementation(async () => ({
      data: { user: { id: 'u2' }, session: { id: 's2' } },
    }));
    answer = (call) =>
      call.path === 'document-corrections' && call.method === 'GET'
        ? { items: [requested], total: 1, page: 1, pageSize: 20 }
        : new Response(null, { status: 404 });
    await renderAt('/document-corrections?tab=submitted', viewOnly);
    const link = await screen.findByTestId('correction-link', {}, WAIT);
    expect(link).toBeVisible();
    expect(
      screen.queryByTestId('correction-withdraw-button'),
    ).not.toBeInTheDocument();

    getSession.mockImplementation(async () => ({
      data: { user: { id: 'u1' }, session: { id: 's1' } },
    }));
    answer = (call) =>
      call.path === 'document-corrections' && call.method === 'GET'
        ? {
            items: [{ ...requested, approvalStatus: 'processing' }],
            total: 1,
            page: 1,
            pageSize: 20,
          }
        : new Response(null, { status: 404 });
    await renderAt('/document-corrections?tab=submitted', full);
    await waitFor(
      () =>
        expect(
          screen.queryByTestId('correction-withdraw-button'),
        ).not.toBeInTheDocument(),
      WAIT,
    );
  });
});
