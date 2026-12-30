import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import { apiClientToken, ApiClientError } from '@nocobase/app-client';
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import applicationRoutes from '../../client/routes.js';
import QualityPage from '../../client/pages/quality/index.js';
import FeedbackListPage from '../../client/pages/feedbacks/index.js';
import FeedbackNewPage from '../../client/pages/feedbacks/new.js';
import FeedbackDetailPage from '../../client/pages/feedbacks/detail.js';
import { FeedbackClient } from '../../client/pages/feedbacks/client.js';
import {
  FEEDBACK_COLUMNS,
  useFeedbackColumns,
} from '../../client/pages/feedbacks/columns.js';
import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';
import { CHANGE_FIELD_KEYS } from '../../client/components/erp/operation-log-shared.js';

import { feedbackErrorText } from '../../client/pages/feedbacks/reasons.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-026 页面切片。用真实的应用 hook 与路由容器（`renderWithApp`），只把 HTTP 换成夹具：
 * `useCan` 走真实的 `GET authorization/permissions`，页面按返回的授权决定看到什么、发什么请求。
 * 这样断言的是「三人看到的页面不同」「请求真的发出去」「拒绝时用户看到哪句话」，
 * 不是被 mock 掉的组件内部状态。
 */

type Answer = unknown;

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => Answer;
const api = vi.fn((call: ApiCall) => answer(call));

function fqcGrant(...actions: string[]): AuthorizationSnapshot {
  return {
    unrestricted: false,
    permissions: [
      { resource: { type: 'composite', id: 'fqc' }, actions },
    ],
  };
}

function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'f-1',
    channel: 'web',
    externalId: null,
    senderName: null,
    senderContact: null,
    content: '尺寸超差，无法装配',
    rawContentType: 'text',
    receivedAt: '2026-11-20T08:00:00.000Z',
    status: 'open',
    customerName: 'Acme',
    productName: 'Bracket',
    model: 'M1',
    batchNo: 'B-7',
    bizDocType: null,
    bizDocNo: null,
    attachmentIds: [],
    ownerId: 'u-1',
    discardedAt: null,
    discardReason: null,
    createdAt: '2026-11-20T08:00:00.000Z',
    updatedAt: '2026-11-20T08:00:00.000Z',
    submitterName: 'Tester',
    attachments: [],
    canEdit: true,
    canDiscard: true,
    ...overrides,
  };
}

function errorResponse(status: number, reason: string): Response {
  return Response.json(
    { error: { message: reason, reason, domain: 'quality' } },
    { status },
  );
}

function LocationProbe(): ReactElement {
  const location = useLocation();
  return <span data-testid='location'>{location.pathname}</span>;
}

async function renderAt(
  route: string,
  overrides: { grants?: AuthorizationSnapshot } = {},
) {
  if (overrides.grants) permissions = overrides.grants;
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/feedbacks' element={<FeedbackListPage />}>
          <Route path='new' element={<FeedbackNewPage />} />
          <Route path=':feedbackId' element={<FeedbackDetailPage />} />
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

const getSession = vi.fn(async () => ({ data: null }));

async function waitForPermissions(): Promise<void> {
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'GET', path: 'authorization/permissions' }),
    ),
  );
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  permissions = fqcGrant('submit');
  answer = (call: ApiCall) => {
    if (call.path === 'authorization/permissions') return { data: permissions };
    if (call.path === 'quality/feedbacks/mine') return { data: [], meta: { total: 0 } };
    if (call.path === 'quality/feedbacks') return { data: [], meta: { total: 0 } };
    return new Response(null, { status: 404 });
  };
});

describe('R-026 三个身份看到的页面不同', () => {
  it('普通员工只看到提交与我的，没有筛选与行上的维护按钮', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks/mine')
        return { data: [row()], meta: { total: 1, page: 1, pageSize: 20 } };
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks');

    expect(
      await screen.findByRole('button', { name: enUS.feedbacks.new }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Acme')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: enUS.feedbacks.filters.overdue })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: enUS.feedbacks.form.discard })).not.toBeInTheDocument();
    expect(api.mock.calls.map(([call]) => call.path)).not.toContain('quality/feedbacks');
  });

  it('质量员看到全部与四个筛选，没有新建按钮', async () => {
    permissions = fqcGrant('maintain');
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks')
        return { data: [row()], meta: { total: 1, page: 1, pageSize: 20 } };
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks');

    expect(await screen.findByText('Acme')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: enUS.feedbacks.filters.overdue })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: enUS.feedbacks.filters.pending })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: enUS.feedbacks.filters.status })).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: enUS.feedbacks.filters.q })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: enUS.feedbacks.new })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: enUS.feedbacks.form.discard })).toBeInTheDocument();
    expect(api.mock.calls.map(([call]) => call.path)).not.toContain('quality/feedbacks/mine');
  });

  it('两个动作都没有时只看到一句说明，一个业务请求都不发', async () => {
    permissions = fqcGrant();
    await renderAt('/feedbacks');
    await waitForPermissions();

    expect(await screen.findByText(enUS.feedbacks.noAccess)).toBeVisible();
    expect(screen.queryByRole('button', { name: enUS.feedbacks.new })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: enUS.feedbacks.filters.overdue })).not.toBeInTheDocument();
    expect(api.mock.calls.map(([call]) => call.path)).not.toContain('quality/feedbacks');
    expect(api.mock.calls.map(([call]) => call.path)).not.toContain('quality/feedbacks/mine');
  });

  it('只持提交反馈的人打开自己的详情是只读，没有会落库的按钮', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks/mine/f-1')
        return {
          data: row({
            content: '提交人原话',
            progress: {
              status: 'open',
              stage: 'dispatched',
              screening: {
                outcome: 'reviewed',
                summary: '初筛一句话',
                createdAt: '2026-11-20T08:00:00.000Z',
              },
              ticket: {
                code: 'T-1',
                state: 'in_progress',
                assigneeName: '李工',
                resolution: null,
                closedAt: null,
              },
            },
          }),
        };
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/f-1');

    expect(await screen.findByRole('dialog', {
      name: enUS.feedbacks.form.titleEdit,
    })).toBeVisible();
    expect(await screen.findByText('提交人原话')).toBeVisible();
    expect(await screen.findByText(enUS.feedbacks.progress.stage.dispatched)).toBeVisible();
    expect(screen.getByText('初筛一句话')).toBeVisible();
    expect(screen.getByText((text) => text.includes('T-1'))).toBeVisible();
    expect(screen.getByText((text) => text.includes('李工'))).toBeVisible();
    await waitForPermissions();
    expect(api.mock.calls.map(([call]) => call.path)).toContain(
      'quality/feedbacks/mine/f-1',
    );
    expect(api.mock.calls.map(([call]) => call.path)).not.toContain(
      'quality/feedbacks/f-1',
    );
    expect(screen.queryByRole('button', { name: enUS.feedbacks.form.save })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: enUS.feedbacks.form.discard })).not.toBeInTheDocument();
  });

  it('两个动作都没有时打开详情是一句说明，不发业务请求', async () => {
    permissions = fqcGrant();
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/f-1');

    expect(await screen.findByText(enUS.feedbacks.detailNoAccess)).toBeVisible();
    await waitForPermissions();
    expect(api.mock.calls.map(([call]) => call.path)).not.toContain('quality/feedbacks/f-1');
    expect(api.mock.calls.map(([call]) => call.path)).not.toContain(
      'quality/feedbacks/mine/f-1',
    );
  });
});

describe('R-026 我的反馈进度', () => {
  it('列表显示进度列：待复核、已派单、已丢弃与工单经办人', async () => {
    permissions = fqcGrant('submit');
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks/mine')
        return {
          data: [
            row({
              id: 'f-pending',
              customerName: 'Pending Co',
              progress: {
                status: 'open',
                stage: 'needs-review',
                screening: {
                  outcome: 'needs-review',
                  summary: '待复核摘要',
                  createdAt: '2026-11-20T08:00:00.000Z',
                },
                ticket: null,
              },
            }),
            row({
              id: 'f-active',
              customerName: 'Active Co',
              progress: {
                status: 'open',
                stage: 'dispatched',
                screening: {
                  outcome: 'reviewed',
                  summary: '已派单摘要',
                  createdAt: '2026-11-20T08:00:00.000Z',
                },
                ticket: {
                  code: 'T-100',
                  state: 'in_progress',
                  assigneeName: '王工',
                  resolution: null,
                  closedAt: null,
                },
              },
            }),
            row({
              id: 'f-discarded',
              customerName: 'Discarded Co',
              status: 'discarded',
              canEdit: false,
              canDiscard: false,
              progress: {
                status: 'discarded',
                stage: 'discarded',
                screening: {
                  outcome: 'needs-review',
                  summary: '丢弃前的摘要',
                  createdAt: '2026-11-20T08:00:00.000Z',
                },
                ticket: null,
              },
            }),
          ],
          meta: { total: 3, page: 1, pageSize: 20 },
        };
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks');

    expect(await screen.findByText('Pending Co')).toBeInTheDocument();
    expect(
      screen.getByRole('columnheader', { name: enUS.feedbacks.list.progress }),
    ).toBeInTheDocument();
    const progressCells = screen.getAllByTestId('feedback-progress-cell');
    expect(progressCells).toHaveLength(3);
    expect(
      within(progressCells[0]!).getByText(enUS.feedbacks.progress.stage['needs-review']),
    ).toBeVisible();
    expect(
      within(progressCells[1]!).getByText(enUS.feedbacks.progress.stage.dispatched),
    ).toBeVisible();
    expect(
      within(progressCells[2]!).getByText(enUS.feedbacks.progress.stage.discarded),
    ).toBeVisible();
    expect(screen.getByText('待复核摘要')).toBeVisible();
    const ticketLine = within(progressCells[1]!).getByText((text) =>
      text.includes('T-100'),
    );
    expect(ticketLine).toHaveTextContent(enUS.quality.states.in_progress);
    expect(ticketLine).toHaveTextContent('王工');
    // 提交人的行上有打开只读详情的入口，没有编辑与丢弃。
    const detailLinks = screen.getAllByRole('button', {
      name: enUS.feedbacks.list.detail,
    });
    expect(detailLinks.length).toBe(3);
    expect(screen.queryByRole('button', { name: enUS.feedbacks.form.discard })).not.toBeInTheDocument();
  });

  it('进度筛选默认全部，切换后按进度查询', async () => {
    permissions = fqcGrant('submit');
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks/mine')
        return { data: [], meta: { total: 0, page: 1, pageSize: 20 } };
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks');
    await waitForPermissions();

    const queries = () =>
      api.mock.calls
        .filter(([call]) => call.path === 'quality/feedbacks/mine')
        .map(([call]) => (call.query ?? {}) as Record<string, unknown>);
    await waitFor(() => expect(queries().length).toBeGreaterThan(0));
    expect(queries()[0]).not.toHaveProperty('progress');

    const select = screen.getByRole('combobox', {
      name: enUS.feedbacks.filters.progress,
    });
    await userEvent.click(select);
    await userEvent.click(
      await screen.findByRole('option', {
        name: enUS.feedbacks.filters.progressPendingReview,
      }),
    );
    await waitFor(() =>
      expect(queries().some((query) => query.progress === 'pending-review')).toBe(true),
    );

    await userEvent.click(select);
    await userEvent.click(
      await screen.findByRole('option', {
        name: enUS.feedbacks.filters.progressInProgress,
      }),
    );
    await waitFor(() =>
      expect(queries().some((query) => query.progress === 'in-progress')).toBe(true),
    );

    await userEvent.click(select);
    await userEvent.click(
      await screen.findByRole('option', {
        name: enUS.feedbacks.filters.progressClosed,
      }),
    );
    await waitFor(() =>
      expect(queries().some((query) => query.progress === 'closed')).toBe(true),
    );

    await userEvent.click(select);
    await userEvent.click(
      await screen.findByRole('option', {
        name: enUS.feedbacks.filters.progressAll,
      }),
    );
    await waitFor(() => expect(queries().length).toBeGreaterThan(0));
    expect(queries()[queries().length - 1]).not.toHaveProperty('progress');
  });

  it('手机卡片上进度字段带列名', async () => {
    permissions = fqcGrant('submit');
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks/mine')
        return {
          data: [
            row({
              id: 'f-card',
              customerName: 'Card Co',
              progress: {
                status: 'open',
                stage: 'dispatched',
                screening: {
                  outcome: 'reviewed',
                  summary: '卡片摘要',
                  createdAt: '2026-11-20T08:00:00.000Z',
                },
                ticket: {
                  code: 'T-CARD',
                  state: 'open',
                  assigneeName: '赵工',
                  resolution: null,
                  closedAt: null,
                },
              },
            }),
          ],
          meta: { total: 1, page: 1, pageSize: 20 },
        };
      return new Response(null, { status: 404 });
    };
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      await renderAt('/feedbacks');
      const title = await screen.findByText('Card Co');
      const card = title.closest('[data-slot="record-card"]');
      expect(card, '手机视口要渲染卡片').not.toBeNull();
      const scope = within(card as HTMLElement);
      expect(scope.getByText(enUS.feedbacks.list.progress)).toBeVisible();
      expect(scope.getByText(enUS.feedbacks.progress.stage.dispatched)).toBeVisible();
      expect(scope.getByText('T-CARD', { exact: false })).toBeVisible();
      expect(scope.getByText((text) => text.includes('赵工'))).toBeVisible();
      expect(screen.queryByTestId('feedback-row-cells')).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('手机卡片显示产品与批次的列名和值', async () => {
    permissions = fqcGrant('submit');
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks/mine')
        return { data: [row({ id: 'f-card-product', customerName: 'Product Card Co', productName: 'Bracket', batchNo: 'B-7' })], meta: { total: 1, page: 1, pageSize: 20 } };
      return new Response(null, { status: 404 });
    };
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      await renderAt('/feedbacks');
      const title = await screen.findByText('Product Card Co');
      const card = title.closest('[data-slot="record-card"]');
      expect(card).not.toBeNull();
      const scope = within(card as HTMLElement);
      expect(scope.getByText(enUS.feedbacks.list.product)).toBeVisible();
      expect(scope.getByText('Bracket')).toBeVisible();
      expect(scope.getByText(enUS.feedbacks.list.batch)).toBeVisible();
      expect(scope.getByText('B-7')).toBeVisible();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('客户端按 mine 详情路径读取自己的反馈单', async () => {
    const request = vi.fn(async () => ({ data: row() }));
    const client = new FeedbackClient({ request } as never);
    await client.mineDetail('f-1');
    expect(request.mock.calls[0]![0]).toMatchObject({
      path: 'quality/feedbacks/mine/f-1',
    });
  });
});

describe('R-026 新建与编辑的门槛', () => {
  it('只给页面授权和 maintain 的人敲新建地址，看到说明且不渲染表单', async () => {
    permissions = fqcGrant('maintain');
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/new');

    expect(await screen.findByText(enUS.feedbacks.newNoAccess)).toBeVisible();
    await waitForPermissions();
    expect(screen.queryByRole('button', { name: enUS.feedbacks.form.submit })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(
      api.mock.calls.filter(
        ([call]) => call.method === 'POST' && call.path === 'quality/feedbacks',
      ),
    ).toHaveLength(0);
  });

  it('已丢弃的行不显示编辑表单与保存按钮', async () => {
    permissions = fqcGrant('maintain');
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks/f-1')
        return {
          data: row({
            status: 'discarded',
            canEdit: false,
            canDiscard: false,
          }),
        };
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/f-1');

    expect(
      await screen.findByText(enUS.feedbacks.detail.readOnly),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: enUS.feedbacks.form.save })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: enUS.feedbacks.form.discard })).not.toBeInTheDocument();
  });

  it('编辑态把清空的文本字段显式发 null，且 PATCH 不带 channel/content', async () => {
    permissions = fqcGrant('maintain');
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks/f-1')
        return { data: row({ note: 'old note', productName: 'Bracket', model: 'M1' }) };
      if (call.path === 'quality/feedbacks/f-1' && call.method === 'PATCH')
        return { data: row() };
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/f-1');
    const dialog = await screen.findByRole('dialog', {
      name: enUS.feedbacks.form.titleEdit,
    });
    await userEvent.clear(
      await within(dialog).findByRole('textbox', { name: enUS.feedbacks.form.note }),
    );
    await userEvent.clear(
      await within(dialog).findByRole('textbox', { name: enUS.feedbacks.form.productName }),
    );
    await userEvent.click(
      within(dialog).getByRole('button', { name: enUS.feedbacks.form.save }),
    );

    await waitFor(() =>
      expect(api).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'PATCH',
          path: 'quality/feedbacks/f-1',
          json: expect.objectContaining({
            note: null,
            productName: null,
          }),
        }),
      ),
    );
    const patch = api.mock.calls.find(
      ([call]) => call.method === 'PATCH' && call.path === 'quality/feedbacks/f-1',
    )![0].json as Record<string, unknown>;
    expect(patch).not.toHaveProperty('channel');
    expect(patch).not.toHaveProperty('content');
    // 客户端总是带上加载表单时读到的附件旧值，服务端才认得出陈旧表单。
    expect(patch).toMatchObject({ expectedAttachmentIds: [] });
  });

  it('冲突后表单跟着新详情重建：再保存发出的是新附件配新版本', async () => {
    permissions = fqcGrant('maintain');
    let detailLoads = 0;
    let patchCount = 0;
    const fresh = {
      attachmentIds: ['file-9'],
      attachments: [
        {
          id: 'file-9',
          filename: 'other.png',
          mimeType: 'image/png',
          size: 3,
          url: '/api/quality/feedbacks/f-1/attachments/file-9',
        },
      ],
    };
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks/f-1' && call.method === 'PATCH') {
        patchCount += 1;
        // 第一次撞冲突；重建后的表单再保存应当带着新附件成功。
        return patchCount === 1
          ? errorResponse(409, 'FEEDBACK_CONFLICT')
          : { data: row(fresh) };
      }
      if (call.path === 'quality/feedbacks/f-1') {
        detailLoads += 1;
        return { data: row(detailLoads > 1 ? fresh : {}) };
      }
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/f-1');
    const dialog = await screen.findByRole('dialog', {
      name: enUS.feedbacks.form.titleEdit,
    });
    await userEvent.click(
      await within(dialog).findByRole('button', { name: enUS.feedbacks.form.save }),
    );

    await waitFor(() =>
      expect(
        within(dialog)
          .getAllByRole('alert')
          .some((node) => node.textContent?.includes(enUS.feedbacks.errors.feedbackConflict)),
      ).toBe(true),
    );
    await waitFor(() => expect(detailLoads).toBeGreaterThanOrEqual(2));

    // 关键：查表单自己的附件列表，不是包住整页的对话框（那里还有详情列表）。
    const formList = within(dialog).getByTestId('feedback-attachment-list');
    expect(await within(formList).findByText('other.png')).toBeVisible();

    await userEvent.click(
      await within(dialog).getByRole('button', { name: enUS.feedbacks.form.save }),
    );
    await waitFor(() => expect(patchCount).toBe(2));
    const second = api.mock.calls.filter(
      ([call]) => call.method === 'PATCH' && call.path === 'quality/feedbacks/f-1',
    )[1]![0].json as Record<string, unknown>;
    expect(second).toMatchObject({
      attachmentIds: ['file-9'],
      expectedAttachmentIds: ['file-9'],
    });
  });

  it.each([
    ['ATTACHMENT_NOT_FOUND', 404, 'attachmentNotFound'],
    ['OPERATION_CONFLICT', 409, 'operationConflict'],
    ['INVALID_MULTIPART', 400, 'invalidMultipart'],
    ['UNSUPPORTED_MEDIA_TYPE', 415, 'unsupportedMediaType'],
  ])('%s 也有专属的一句话', async (reason, status, key) => {
    const spy = vi.spyOn(FeedbackClient.prototype, 'upload').mockRejectedValue(
      new ApiClientError(reason, {
        status,
        reason,
        method: 'POST',
        url: '/api/quality/feedback-files',
      }),
    );
    try {
      await renderAt('/feedbacks/new');
      const dialog = await screen.findByRole('dialog', {
        name: enUS.feedbacks.form.titleNew,
      });
      await userEvent.upload(
        within(dialog).getByTestId('attachment-file-input'),
        new File(['abc'], 'photo.png', { type: 'image/png' }),
      );
      // S2b：失败项带「Attachment not uploaded: <原因句>」前缀，单独列在失败清单里。
      const message = enUS.feedbacks.errors[
        key as keyof typeof enUS.feedbacks.errors
      ] as string;
      const failures = await within(dialog).findByTestId('feedback-upload-failures');
      expect(
        await within(failures).findByText((text) => text.includes(message)),
      ).toBeVisible();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('R-026 提交', () => {
  it('替客户记录：客户不填提交不了，填了能提交并回到列表', async () => {
    let created = false;
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks' && call.method === 'POST') {
        created = true;
        return { data: row({ id: 'f-new', customerName: 'New Co' }) };
      }
      if (call.path === 'quality/feedbacks/mine')
        return { data: created ? [row({ id: 'f-new', customerName: 'New Co' })] : [], meta: { total: 0 } };
      return new Response(null, { status: 404 });
    };
    const view = await renderAt('/feedbacks/new');

    const dialog = await screen.findByRole('dialog', { name: enUS.feedbacks.form.titleNew });
    await userEvent.click(within(dialog).getByRole('radio', { name: enUS.feedbacks.form.sourceProxy }));
    expect(await within(dialog).findByText(enUS.feedbacks.form.customerName)).toBeVisible();
    expect(within(dialog).queryByText(enUS.feedbacks.form.senderName)).toBeInTheDocument();
    // 描述先填好，单独把客户留空：这条只守「替客户记录必须填客户」，不被描述的必填挡住。
    await userEvent.type(within(dialog).getByRole('textbox', { name: enUS.feedbacks.form.content }), '尺寸超差');
    await userEvent.click(within(dialog).getByRole('button', { name: enUS.feedbacks.form.submit }));
    expect(created, '客户没填时不能发出提交').toBe(false);
    expect(await screen.findByText(enUS.feedbacks.errors.customerRequired)).toBeVisible();

    await userEvent.type(within(dialog).getByRole('textbox', { name: enUS.feedbacks.form.customerName }), 'New Co');
    await userEvent.click(within(dialog).getByRole('button', { name: enUS.feedbacks.form.submit }));

    await waitFor(() => expect(view.toasts()).toEqual([
      expect.objectContaining({ type: 'success', title: enUS.feedbacks.form.created }),
    ]));
    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent(/^\/feedbacks$/),
      { timeout: 15_000 },
    );
    expect(await screen.findByText('New Co')).toBeInTheDocument();
  });

  it('本地校验被拦：滚到出错字段并聚焦、标 aria-invalid；改值后旧错清除', async () => {
    const scroll = vi.fn();
    const proto = HTMLElement.prototype as { scrollIntoView?: unknown };
    const previous = proto.scrollIntoView;
    proto.scrollIntoView = scroll;
    try {
      let created = false;
      answer = (call) => {
        if (call.path === 'authorization/permissions') return { data: permissions };
        if (call.path === 'quality/feedbacks' && call.method === 'POST') {
          created = true;
          return { data: row({ id: 'f-new' }) };
        }
        return new Response(null, { status: 404 });
      };
      await renderAt('/feedbacks/new');
      const dialog = await screen.findByRole('dialog', {
        name: enUS.feedbacks.form.titleNew,
      });
      await userEvent.click(
        within(dialog).getByRole('button', { name: enUS.feedbacks.form.submit }),
      );
      const content = await within(dialog).findByRole('textbox', {
        name: enUS.feedbacks.form.content,
      });
      const message = enUS.feedbacks.form.contentRequired;
      await within(dialog).findByText(message);
      await waitFor(() => {
        expect(content).toHaveFocus();
        expect(content).toHaveAttribute('aria-invalid', 'true');
        expect(content).toHaveAttribute('aria-describedby', 'feedback-content-error');
        expect(document.getElementById('feedback-content-error')).toHaveTextContent(message);
        expect(scroll).toHaveBeenCalledWith(
          expect.objectContaining({ block: 'center' }),
        );
        const errorScroll = scroll.mock.contexts.findIndex(
          (context) =>
            context instanceof HTMLElement &&
            context.id === 'feedback-content-error',
        );
        expect(errorScroll).toBeGreaterThanOrEqual(0);
        expect(scroll.mock.calls[errorScroll]?.[0]).toEqual(
          expect.objectContaining({ block: 'nearest' }),
        );
      }, { timeout: 15_000 });
      expect(created).toBe(false);

      await userEvent.type(content, '尺寸超差');
      await waitFor(() => {
        expect(within(dialog).queryByText(message)).not.toBeInTheDocument();
        expect(content).not.toHaveAttribute('aria-invalid');
      }, { timeout: 15_000 });
    } finally {
      if (previous === undefined) delete proto.scrollIntoView;
      else proto.scrollIntoView = previous;
    }
  });

  it('G36：提交反馈同步连点两次只发一次 POST，成功后不弹放弃修改确认框', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let created = false;
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks' && call.method === 'POST') {
        return gate.then(() => {
          created = true;
          return { data: row({ id: 'f-new' }) };
        });
      }
      if (call.path === 'quality/feedbacks/mine')
        return { data: created ? [row({ id: 'f-new' })] : [], meta: { total: created ? 1 : 0 } };
      if (call.path === 'quality/feedbacks') return { data: [], meta: { total: 0 } };
      return new Response(null, { status: 404 });
    };
    const view = await renderAt('/feedbacks/new');
    const dialog = await screen.findByRole('dialog', { name: enUS.feedbacks.form.titleNew });
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: enUS.feedbacks.form.content }),
      '尺寸超差',
    );
    const submitButton = await within(dialog).findByRole('button', {
      name: enUS.feedbacks.form.submit,
    });
    // 同一批事件里连点两次：第二次点击不应该吞掉保存标记、触发「放弃修改」。
    await act(async () => {
      submitButton.click();
      expect(
        submitButton.disabled ||
          submitButton.getAttribute('aria-busy') === 'true',
      ).toBe(true);
      submitButton.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const postCalls = () =>
      api.mock.calls
        .map(([call]) => call as ApiCall)
        .filter(
          (call) => call.method === 'POST' && call.path === 'quality/feedbacks',
        );
    expect(postCalls()).toHaveLength(1);
    await act(async () => {
      release();
    });
    await waitFor(
      () => expect(screen.getByTestId('location')).toHaveTextContent(/^\/feedbacks$/),
      { timeout: 15_000 },
    );
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(view.toasts()).toEqual([
      expect.objectContaining({ type: 'success', title: enUS.feedbacks.form.created }),
    ]);
  });

  it('本人提交时客户、联系人、联系方式不出现', async () => {
    await renderAt('/feedbacks/new');
    const dialog = await screen.findByRole('dialog', { name: enUS.feedbacks.form.titleNew });
    expect(within(dialog).queryByText(enUS.feedbacks.form.customerName)).not.toBeInTheDocument();
    expect(within(dialog).queryByText(enUS.feedbacks.form.senderName)).not.toBeInTheDocument();
    expect(within(dialog).queryByText(enUS.feedbacks.form.senderContact)).not.toBeInTheDocument();
  });

  it('400 CUSTOMER_REQUIRED 映射成看得懂的一句话', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks' && call.method === 'POST')
        return errorResponse(400, 'CUSTOMER_REQUIRED');
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/new');
    const dialog = await screen.findByRole('dialog', { name: enUS.feedbacks.form.titleNew });
    await userEvent.click(within(dialog).getByRole('radio', { name: enUS.feedbacks.form.sourceProxy }));
    await userEvent.type(within(dialog).getByRole('textbox', { name: enUS.feedbacks.form.customerName }), 'Acme');
    await userEvent.type(within(dialog).getByRole('textbox', { name: enUS.feedbacks.form.content }), '尺寸超差');
    await userEvent.click(within(dialog).getByRole('button', { name: enUS.feedbacks.form.submit }));

    expect(await screen.findByText(enUS.feedbacks.errors.customerRequired)).toBeVisible();
  });

  it('认不出的原因码按状态码兜底，不把英文原因码端给用户', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks' && call.method === 'POST')
        // 原因码认不出时按 409 状态兜底，不再把英文原因码端给用户。
        return errorResponse(409, 'SOMETHING_NEW');
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/new');
    const dialog = await screen.findByRole('dialog', { name: enUS.feedbacks.form.titleNew });
    await userEvent.type(within(dialog).getByRole('textbox', { name: enUS.feedbacks.form.content }), '尺寸超差');
    await userEvent.click(within(dialog).getByRole('button', { name: enUS.feedbacks.form.submit }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(enUS.feedbacks.errors.conflict);
    expect(alert).not.toHaveTextContent('SOMETHING_NEW');
  });

  it('401 说会话已过期，不带原因码', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks' && call.method === 'POST')
        return errorResponse(401, 'AUTHENTICATION_REQUIRED');
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/new');
    const dialog = await screen.findByRole('dialog', { name: enUS.feedbacks.form.titleNew });
    await userEvent.type(within(dialog).getByRole('textbox', { name: enUS.feedbacks.form.content }), '尺寸超差');
    await userEvent.click(within(dialog).getByRole('button', { name: enUS.feedbacks.form.submit }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(enUS.feedbacks.errors.session);
    expect(alert).not.toHaveTextContent('AUTHENTICATION_REQUIRED');
    expect(alert).not.toHaveTextContent('401');
  });

  it('400 校验没过时说请检查填写的内容，并带上服务端给的具体原因', async () => {
    const detail = 'String must contain at most 8000 character(s)';
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks' && call.method === 'POST')
        return Response.json(
          {
            error: {
              message: 'The request contains invalid fields.',
              reason: 'INVALID_INPUT',
              domain: 'app',
              fieldViolations: [{ field: 'content', description: detail }],
            },
          },
          { status: 400 },
        );
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/new');
    const dialog = await screen.findByRole('dialog', { name: enUS.feedbacks.form.titleNew });
    await userEvent.type(within(dialog).getByRole('textbox', { name: enUS.feedbacks.form.content }), '尺寸超差');
    await userEvent.click(within(dialog).getByRole('button', { name: enUS.feedbacks.form.submit }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      enUS.feedbacks.errors.invalidInputWith.replace('{{detail}}', detail),
    );
    expect(alert).not.toHaveTextContent('INVALID_INPUT');
  });

  it('400 校验没过且服务端没给具体原因时，只说请检查填写的内容', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks' && call.method === 'POST')
        return errorResponse(400, 'INVALID_INPUT');
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/new');
    const dialog = await screen.findByRole('dialog', { name: enUS.feedbacks.form.titleNew });
    await userEvent.type(within(dialog).getByRole('textbox', { name: enUS.feedbacks.form.content }), '尺寸超差');
    await userEvent.click(within(dialog).getByRole('button', { name: enUS.feedbacks.form.submit }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(enUS.feedbacks.errors.invalidInput);
    expect(alert).not.toHaveTextContent('INVALID_INPUT');
    expect(alert).not.toHaveTextContent('(');
  });

  it('PRINCIPAL_REQUIRED 有自己的一句话，不带原因码', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks' && call.method === 'POST')
        return errorResponse(403, 'PRINCIPAL_REQUIRED');
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/new');
    const dialog = await screen.findByRole('dialog', { name: enUS.feedbacks.form.titleNew });
    await userEvent.type(within(dialog).getByRole('textbox', { name: enUS.feedbacks.form.content }), '尺寸超差');
    await userEvent.click(within(dialog).getByRole('button', { name: enUS.feedbacks.form.submit }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(enUS.feedbacks.errors.principalRequired);
    expect(alert).not.toHaveTextContent('PRINCIPAL_REQUIRED');
  });
});

describe('R-026 附件上传（S4 契约）', () => {
  const png = () => new File(['abc'], 'photo.png', { type: 'image/png' });
  const uploaded = {
    id: 'file-1',
    filename: 'photo.png',
    mimeType: 'image/png',
    size: 3,
  };

  it('客户端按 multipart 的 file 字段调用上传端点', async () => {
    const request = vi.fn(async () => ({ data: uploaded }));
    const client = new FeedbackClient({ request } as never);
    const file = png();
    expect(await client.upload(file)).toEqual(uploaded);

    const options = request.mock.calls[0]![0] as {
      method: string;
      path: string;
      body: FormData;
    };
    expect(options.path).toBe('quality/feedback-files');
    expect(options.method).toBe('POST');
    expect(options.body, 'body 是 multipart').toBeInstanceOf(FormData);
    expect(options.body.get('file'), '文件字段名是 file').toBe(file);
  });

  it('上传成功后把标识放进新建请求的 attachmentIds', async () => {
    const spy = vi
      .spyOn(FeedbackClient.prototype, 'upload')
      .mockResolvedValue(uploaded);
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks' && call.method === 'POST')
        return { data: row({ id: 'f-new' }) };
      if (call.path === 'quality/feedbacks/mine') return { data: [], meta: { total: 0 } };
      return new Response(null, { status: 404 });
    };
    try {
      const view = await renderAt('/feedbacks/new');
      const dialog = await screen.findByRole('dialog', {
        name: enUS.feedbacks.form.titleNew,
      });

      await userEvent.upload(
        within(dialog).getByTestId('attachment-file-input'),
        png(),
      );
      await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
      expect(await within(dialog).findByText('photo.png')).toBeVisible();

      await userEvent.type(
        within(dialog).getByRole('textbox', { name: enUS.feedbacks.form.content }),
        '尺寸超差',
      );
      await userEvent.click(
        within(dialog).getByRole('button', { name: enUS.feedbacks.form.submit }),
      );
      await waitFor(() =>
        expect(api).toHaveBeenCalledWith(
          expect.objectContaining({
            method: 'POST',
            path: 'quality/feedbacks',
            json: expect.objectContaining({ attachmentIds: ['file-1'] }),
          }),
        ),
      );
      expect(view.toasts()).toEqual([
        expect.objectContaining({
          type: 'success',
          title: enUS.feedbacks.form.created,
        }),
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it.each([
    [413, 'FILE_TOO_LARGE', 'fileTooLarge'],
    [415, 'FILE_TYPE_NOT_ALLOWED', 'fileType'],
  ])('上传被服务端以 %s %s 拒绝时给出看得懂的提示', async (status, reason, key) => {
    const spy = vi.spyOn(FeedbackClient.prototype, 'upload').mockRejectedValue(
      new ApiClientError(reason, {
        status,
        reason,
        method: 'POST',
        url: '/api/quality/feedback-files',
      }),
    );
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks' && call.method === 'POST')
        return { data: row({ id: 'f-new' }) };
      if (call.path === 'quality/feedbacks/mine') return { data: [], meta: { total: 0 } };
      return new Response(null, { status: 404 });
    };
    try {
      await renderAt('/feedbacks/new');
      const dialog = await screen.findByRole('dialog', {
        name: enUS.feedbacks.form.titleNew,
      });

      await userEvent.upload(
        within(dialog).getByTestId('attachment-file-input'),
        png(),
      );
      const message = enUS.feedbacks.errors[
        key as keyof typeof enUS.feedbacks.errors
      ] as string;
      const failures = await within(dialog).findByTestId('feedback-upload-failures');
      expect(
        await within(failures).findByText((text) => text.includes(message)),
      ).toBeVisible();
      // S2b：失败文件留在失败清单里说明原因，但绝不能进「已上传」清单。
      const uploadedList = within(dialog).getByTestId('feedback-attachment-list');
      expect(within(uploadedList).queryByText('photo.png')).not.toBeInTheDocument();

      // 上传失败的文件绝不能被带进提交请求。
      await userEvent.type(
        within(dialog).getByRole('textbox', { name: enUS.feedbacks.form.content }),
        '尺寸超差',
      );
      await userEvent.click(
        within(dialog).getByRole('button', { name: enUS.feedbacks.form.submit }),
      );
      await waitFor(() =>
        expect(api).toHaveBeenCalledWith(
          expect.objectContaining({
            path: 'quality/feedbacks',
            json: expect.objectContaining({ attachmentIds: [] }),
          }),
        ),
      );
    } finally {
      spy.mockRestore();
    }
  });
});

describe('R-026 附件数量上限', () => {
  it('一次选 12 个只上传 10 个，不制造孤儿文件', async () => {
    let uploaded = 0;
    const spy = vi
      .spyOn(FeedbackClient.prototype, 'upload')
      .mockImplementation(async () => ({
        id: `file-${uploaded++}`,
        filename: 'photo.png',
        mimeType: 'image/png',
        size: 3,
      }));
    try {
      await renderAt('/feedbacks/new');
      const dialog = await screen.findByRole('dialog', {
        name: enUS.feedbacks.form.titleNew,
      });
      const files = Array.from(
        { length: 12 },
        (_, index) =>
          new File(['abc'], `photo-${index}.png`, { type: 'image/png' }),
      );
      await userEvent.upload(
        within(dialog).getByTestId('attachment-file-input'),
        files,
      );
      await waitFor(() => expect(spy).toHaveBeenCalledTimes(10));
      expect(spy.mock.calls.map(([file]) => (file as File).name)).toEqual(
        files.slice(0, 10).map((file) => file.name),
      );
    } finally {
      spy.mockRestore();
    }
  });
});

describe('R-026 筛选', () => {
  it('「超过七天未处理」发出 overdue=true，隐含待处理', async () => {
    permissions = fqcGrant('maintain');
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks')
        return { data: [row()], meta: { total: 1 } };
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks');
    await screen.findByText('Acme');

    await userEvent.click(screen.getByRole('button', { name: enUS.feedbacks.filters.overdue }));

    await waitFor(() =>
      expect(api).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'GET',
          path: 'quality/feedbacks',
          query: expect.objectContaining({ overdue: 'true', pending: 'true' }),
        }),
      ),
    );
  });
});

describe('R-026 丢弃', () => {
  it('要先确认，取消不发出请求', async () => {
    permissions = fqcGrant('maintain');
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks')
        return { data: [row()], meta: { total: 1 } };
      if (call.path === 'quality/feedbacks/f-1')
        return { data: row() };
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/f-1');
    await userEvent.click(await screen.findByRole('button', { name: enUS.feedbacks.form.discard }));

    const dialog = await screen.findByRole('alertdialog', { name: enUS.feedbacks.form.discardTitle });
    expect(within(dialog).getByRole('button', { name: enUS.feedbacks.form.discardConfirm })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: enUS.actions.cancel }));
    expect(api.mock.calls.some(([call]) => String(call.path).includes('/discard'))).toBe(false);
  });

  it('已有工单的 409 FEEDBACK_DISPATCHED 挡住并说明原因', async () => {
    permissions = fqcGrant('maintain');
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks/f-1') return { data: row() };
      if (String(call.path).includes('/discard'))
        return errorResponse(409, 'FEEDBACK_DISPATCHED');
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/f-1');
    await userEvent.click(await screen.findByRole('button', { name: enUS.feedbacks.form.discard }));
    const dialog = await screen.findByRole('alertdialog', { name: enUS.feedbacks.form.discardTitle });
    await userEvent.click(within(dialog).getByRole('button', { name: enUS.feedbacks.form.discardConfirm }));

    expect(await screen.findByText(enUS.feedbacks.errors.dispatched)).toBeVisible();
  });
});

describe('R-026 质量页的新建反馈入口', () => {
  async function renderQualityAt(grants: AuthorizationSnapshot) {
    permissions = grants;
    return renderWithApp(
      <AuthenticationProvider>
        <QualityPage />
      </AuthenticationProvider>,
      {
        route: '/quality',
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

  it('两个业务动作都没有时不显示入口，槽位也不报错', async () => {
    await renderQualityAt(fqcGrant());
    await waitForPermissions();

    const entry = await screen.findByTestId('feedback-entry');
    expect(entry).toHaveClass('min-h-11');
    expect(
      within(entry).queryByRole('button', { name: enUS.quality.newFeedback }),
    ).not.toBeInTheDocument();
    expect(
      api.mock.calls.map(([call]) => call.path),
    ).not.toContain('quality/intake');
  });

  it('权限悬置期槽位保持同一高度，落定后按钮在原节点里出现', async () => {
    const gate = Promise.withResolvers<unknown>();
    const priorAnswer = answer;
    answer = (call) => {
      if (call.path === 'authorization/permissions') return gate.promise;
      return priorAnswer(call);
    };
    try {
      await renderQualityAt(fqcGrant('view', 'submit'));

      const entry = await screen.findByTestId('feedback-entry');
      expect(entry).toHaveClass('min-h-11');
      expect(
        within(entry).queryByRole('button', { name: enUS.quality.newFeedback }),
      ).not.toBeInTheDocument();

      await act(async () => gate.resolve({ data: permissions }));

      const link = await within(entry).findByRole('button', {
        name: enUS.quality.newFeedback,
      });
      expect(screen.getByTestId('feedback-entry')).toBe(entry);
      expect(link.getAttribute('href')).toMatch(/\/feedbacks\/new$/);
    } finally {
      answer = priorAnswer;
    }
  });
});

describe('R-026 稳定性', () => {
  it('骨架行渲染真实行标签，数据行的行类与骨架行一致（等高）', async () => {
    permissions = fqcGrant('maintain');
    const gate = Promise.withResolvers<unknown>();
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks') return gate.promise;
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks');

    const list = await screen.findByTestId('feedback-list');
    const skeletonRows = list.querySelectorAll('[data-testid="feedback-skeleton-row"]');
    expect(skeletonRows, '列表请求还没回来，骨架行应该铺着').toHaveLength(8);
    const skeletonTexts = [...skeletonRows].map((node) => node.textContent ?? '');
    for (const text of skeletonTexts)
      expect(text.length, '每个骨架行都要有真实文本，不是空盒子').toBeGreaterThan(0);
    expect(skeletonTexts[0]).toContain(enUS.feedbacks.loadingRowLabel);
    expect(skeletonRows[0]!.querySelector('[data-slot="skeleton"]'), '骨架块不许撑高行盒').toHaveClass('h-3');
    const rowClass = skeletonRows[0]!.className;

    await act(async () => gate.resolve({ data: [row()], meta: { total: 1 } }));

    const firstCell = await within(list).findByText('Acme');
    const dataRow = firstCell.closest('[data-testid="feedback-row-cells"]') as HTMLElement;
    expect(dataRow.className, '数据行的行类要和骨架行一字不差，高度差才是 0').toBe(rowClass);
    expect(list.querySelectorAll('[data-testid="feedback-skeleton-row"]')).toHaveLength(0);
  });

  it('骨架行与数据行共用带 min-h 的行类和同一组列：数据到达时行高不变', async () => {
    permissions = fqcGrant('maintain');
    const gate = Promise.withResolvers<unknown>();
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks') return gate.promise;
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks');

    const list = await screen.findByTestId('feedback-list');
    const skeletonRows = list.querySelectorAll('[data-testid="feedback-skeleton-row"]');
    expect(skeletonRows, '请求被门控时骨架先铺着').toHaveLength(8);
    const skeletonRow = skeletonRows[0] as HTMLElement;
    // 行高由共享行类里的 min-h 钉住，不受单元格内容（按钮 vs h-3 骨架）影响。
    expect(skeletonRow, '共享行类要锁定到能容纳操作按钮的最小高度，骨架与数据才等高').toHaveClass('min-h-14');
    const skeletonCells = skeletonRow.children.length;
    expect(skeletonCells, '骨架行单元格数 = 列数 + 操作列').toBe(FEEDBACK_COLUMNS.length + 1);
    const rowClass = skeletonRow.className;

    await act(async () => gate.resolve({ data: [row()], meta: { total: 1 } }));

    const dataRow = (await within(list).findByText('Acme')).closest(
      '[data-testid="feedback-row-cells"]',
    ) as HTMLElement | null;
    expect(dataRow, '数据行要出现').not.toBeNull();
    expect(dataRow!.className, '数据行与骨架行用同一个行类，行高差为 0').toBe(rowClass);
    expect(dataRow!.children.length, '数据行与骨架行用同一组列').toBe(skeletonCells);
    expect(list.querySelectorAll('[data-testid="feedback-skeleton-row"]')).toHaveLength(0);
  });

  it('列定义是模块级的稳定引用，不随渲染新建', () => {
    const seen: unknown[] = [];
    const view = renderHook(() => {
      seen.push(useFeedbackColumns());
      return null;
    });
    view.rerender();
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe(seen[0]);
  });

  it('新建表单附件区与提示区定高：0/1/3 个附件和出错提示都不挤动字段', async () => {
    let nextId = 0;
    const spy = vi
      .spyOn(FeedbackClient.prototype, 'upload')
      .mockImplementation(async (file) => ({
        id: `file-${nextId++}`,
        filename: file.name,
        mimeType: file.type || 'image/png',
        size: file.size,
      }));
    try {
      await renderAt('/feedbacks/new');
      const dialog = await screen.findByRole('dialog', {
        name: enUS.feedbacks.form.titleNew,
      });
      const fields = within(dialog).getByTestId('feedback-form-fields');
      const product = within(fields).getByRole('textbox', {
        name: enUS.feedbacks.form.productName,
      });
      const attachmentList = within(dialog).getByTestId('feedback-attachment-list');
      const messages = within(dialog).getByTestId('feedback-form-messages');
      // 空态也占一样高：附件增加只在自己的定高窗口里滚动，提示出现不撑开容器。
      expect(attachmentList, '附件区定高，空态也占位').toHaveClass('h-20');
      expect(attachmentList, '附件多了内部滚动，不把按钮顶走').toHaveClass('overflow-y-auto');
      expect(messages, '提示区定高，空态也占位').toHaveClass('h-16');
      expect(messages, '提示过多时内部滚动，不顶走按钮').toHaveClass('overflow-y-auto');
      expect(within(attachmentList).queryAllByRole('listitem')).toHaveLength(0);

      await userEvent.upload(
        within(dialog).getByTestId('attachment-file-input'),
        new File(['a'], 'one.png', { type: 'image/png' }),
      );
      await waitFor(() =>
        expect(within(attachmentList).getAllByRole('listitem')).toHaveLength(1),
      );
      expect(within(dialog).getByTestId('feedback-form-fields')).toBe(fields);
      expect(within(fields).getByRole('textbox', { name: enUS.feedbacks.form.productName })).toBe(product);

      // 面板从空态切到有文件时换了一套布局，输入框会换节点，不能沿用旧引用。
      await userEvent.upload(
        within(dialog).getByTestId('attachment-file-input'), [
        new File(['b'], 'two.png', { type: 'image/png' }),
        new File(['c'], 'three.png', { type: 'image/png' }),
      ]);
      await waitFor(() =>
        expect(within(attachmentList).getAllByRole('listitem')).toHaveLength(3),
      );
      expect(within(dialog).getByTestId('feedback-form-fields')).toBe(fields);
      expect(attachmentList).toHaveClass('h-20');

      // 空描述提交触发校验提示：字段节点不变，提示区仍定高。
      await userEvent.click(
        within(dialog).getByRole('button', { name: enUS.feedbacks.form.submit }),
      );
      expect(
        await within(messages).findByText(enUS.feedbacks.form.contentRequired),
      ).toBeVisible();
      expect(messages).toHaveClass('h-16');
      expect(within(dialog).getByTestId('feedback-form-fields')).toBe(fields);
      expect(within(fields).getByRole('textbox', { name: enUS.feedbacks.form.productName })).toBe(product);
    } finally {
      spy.mockRestore();
    }
  });

  it('编辑态带三个附件时操作行 sticky 在滚动体内，提交按钮初始可见', async () => {
    permissions = fqcGrant('maintain');
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks/f-1')
        return {
          data: row({
            attachments: [1, 2, 3].map((n) => ({
              id: `a-${n}`,
              filename: `file-${n}.png`,
              mimeType: 'image/png',
              size: 70,
              url: `/api/files/${n}`,
            })),
          }),
        };
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/f-1');

    const dialog = await screen.findByRole('dialog', {
      name: enUS.feedbacks.form.titleEdit,
    });
    // 等详情数据装配完，再量列表里的三个附件，不是空态。
    const attachmentList = await within(dialog).findByTestId('feedback-attachment-list');
    // 等三个附件真的装配完，不是空态就断言。
    await waitFor(() =>
      expect(within(attachmentList).getAllByRole('listitem')).toHaveLength(3),
    );
    const body = dialog.querySelector('[data-slot="route-overlay-body"]');
    expect(body, '内容在可滚动体里').toHaveClass('overflow-y-auto');
    const actions = within(dialog).getByTestId('feedback-form-actions');
    // sticky 把操作行钉在滚动体底部：再多附件也不会把提交按钮挤出可视区。
    expect(actions, '操作行 sticky 在滚动体底部').toHaveClass('sticky');
    expect(actions).toHaveClass('bottom-0');
    expect(actions, '按钮有底色，滚动内容不会透出来').toHaveClass('bg-popover');
    expect(
      within(actions).getByRole('button', { name: enUS.feedbacks.form.save }),
    ).toBeVisible();
  });

});

describe('R-026 对话框路由的页面模块在打开前就绪', () => {
  /** 从真实的应用路由树里取反馈单的子路由，守的是用户实际走的那条路由。 */
  function dialogLoader(name: string) {
    const contribution = applicationRoutes.find((part) =>
      part.routes.some((route) => route.name === 'feedbacks'),
    );
    expect(contribution, '反馈单路由贡献要在应用路由里').toBeDefined();
    const feedbacks = contribution!.routes.find(
      (route) => route.name === 'feedbacks',
    );
    expect(feedbacks, '反馈单路由要在应用路由树里').toBeDefined();
    const child = feedbacks!.children?.find((route) => route.name === name);
    expect(child, `${name} 路由要挂在反馈单下面`).toBeDefined();
    const loader = child!.componentLoader;
    expect(loader, `${name} 路由要有页面 loader`).toBeTypeOf('function');
    return loader!;
  }

  it('新建与详情的 loader 返回同一份已就绪模块，打开时不再现场 import', async () => {
    const newLoader = dialogLoader('feedbackNew');
    const detailLoader = dialogLoader('feedbackDetail');

    // 现场 import() 每次调用都返回一个新 Promise：开对话框那一刻才发模块请求，宿主先渲染「Loading page」占位。
    // 已预加载的 loader 每次给出同一份已 resolve 的模块，打开时没有模块请求也没有占位帧。
    expect(newLoader(), '新建模块不是打开时现场 import').toBe(newLoader());
    expect(detailLoader(), '详情模块不是打开时现场 import').toBe(detailLoader());

    // 同一份模块还得是真页面，不能用一个空壳把断言糊过去。
    expect((await newLoader()).default, 'loader 给出的是真正的新建页').toBe(
      FeedbackNewPage,
    );
    expect((await detailLoader()).default, 'loader 给出的是真正的详情页').toBe(
      FeedbackDetailPage,
    );
  });
});

describe('R-026 反馈单的说法', () => {
  it('两种语言里页面名、计数与提交成功都叫反馈单（feedback sheet）', () => {
    expect(zhCN.feedbacks.mine.title).toBe('我的反馈单');
    expect(zhCN.feedbacks.all.title).toBe('全部反馈单');
    expect(zhCN.feedbacks.form.created).toBe('反馈单已提交');
    expect(zhCN.feedbacks.total).toBe('共 {{count}} 张反馈单');
    expect(enUS.feedbacks.mine.title).toBe('My feedback sheets');
    expect(enUS.feedbacks.all.title).toBe('All feedback sheets');
    expect(enUS.feedbacks.form.created).toBe('Feedback sheet submitted');
    expect(enUS.feedbacks.total).toBe('{{count}} feedback sheets');
  });
});

describe('R-026 失败提示按状态码给话', () => {
  /** 把词条按 en-US 念出来，插值照 t 的做法替换。 */
  function translate(key: string, values?: Record<string, unknown>): string {
    const text = key.split('.').reduce<unknown>(
      (node, part) => (node as Record<string, unknown>)[part],
      enUS,
    ) as string;
    return Object.entries(values ?? {}).reduce(
      (line, [name, value]) => line.replaceAll(`{{${name}}}`, String(value)),
      text,
    );
  }

  it('不是接口返回的错误（例如网络断开）说网络连接不上，不带英文原话', () => {
    const text = feedbackErrorText(new TypeError('Failed to fetch'), translate);
    expect(text).toBe(enUS.feedbacks.errors.network);
    expect(text).not.toContain('Failed to fetch');
  });

  it('FEEDBACK_CONFLICT 与 409 兜底各有一句，且都说刷新后再试', () => {
    const specific = new ApiClientError('Conflict', {
      status: 409,
      reason: 'FEEDBACK_CONFLICT',
      payload: { error: { reason: 'FEEDBACK_CONFLICT' } },
    });
    expect(feedbackErrorText(specific, translate)).toBe(
      enUS.feedbacks.errors.feedbackConflict,
    );
    const generic = new ApiClientError('Conflict', {
      status: 409,
      reason: 'SOMETHING_ELSE',
      payload: { error: { reason: 'SOMETHING_ELSE' } },
    });
    expect(feedbackErrorText(generic, translate)).toBe(enUS.feedbacks.errors.conflict);
    expect(enUS.feedbacks.errors.feedbackConflict).not.toBe(enUS.feedbacks.errors.conflict);
  });

  it('其余没认出的失败只说通用提示，原因码只进控制台日志', () => {
    const error = new ApiClientError('Something broke on the server.', {
      status: 500,
      payload: { error: { message: 'Something broke on the server.', reason: 'INTERNAL' } },
      reason: 'INTERNAL',
    });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const text = feedbackErrorText(error, translate);
      expect(text).toBe(enUS.feedbacks.errors.generic);
      expect(text).not.toContain('INTERNAL');
      expect(spy).toHaveBeenCalledWith(expect.stringContaining('INTERNAL'));
    } finally {
      spy.mockRestore();
    }
  });
});

describe('R-008 S4：内容已清除的附件显示说明与日期', () => {
  it('详情与表单都显示「内容已按保留策略清除」与清除日期，不再是坏图链接', async () => {
    permissions = fqcGrant('maintain');
    const purgedAt = '2026-11-20T10:00:00.000Z';
    const attachment = {
      id: 'file-purged',
      filename: 'purge.png',
      mimeType: 'image/png',
      size: 3,
      url: '/api/quality/feedbacks/f-1/attachments/file-purged',
      purgedAt,
    };
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks/f-1')
        return { data: row({ status: 'open', attachments: [attachment] }) };
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/f-1');

    const dated = new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(
      new Date(purgedAt),
    );
    // 详情列表与编辑表单各显示一条说明与日期；都不是裸链接。
    const notices = await screen.findAllByText((text) =>
      text.includes('Content cleared under retention policy'),
    );
    expect(notices.length).toBeGreaterThanOrEqual(2);
    expect(
      screen.getAllByText(new RegExp(dated.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))).length,
    ).toBeGreaterThanOrEqual(2);
    expect(screen.queryByRole('link', { name: 'purge.png' })).not.toBeInTheDocument();

    const dialog = await screen.findByRole('dialog', { name: enUS.feedbacks.form.titleEdit });
    const list = within(dialog).getByTestId('feedback-attachment-list');
    expect(
      within(list).getAllByText((text) => text.includes('Content cleared under retention policy'))
        .length,
    ).toBeGreaterThanOrEqual(1);
  });
});

describe('R-026 第二片：业务单据类型与业务单号', () => {
  it('新建表单有类型下拉与单号输入，选了「销售订单」填单号能提交', async () => {
    permissions = fqcGrant('submit');
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks' && call.method === 'POST')
        return { data: row({ id: 'f-biz', bizDocType: 'sales_order', bizDocNo: 'SO-FORM-1' }) };
      if (call.path === 'quality/feedbacks/mine')
        return { data: [], meta: { total: 0, page: 1, pageSize: 20 } };
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/new');
    const dialog = await screen.findByRole('dialog', { name: enUS.feedbacks.form.titleNew });
    const fields = within(dialog).getByTestId('feedback-form-fields');
    const typeSelect = within(fields).getByRole('combobox', {
      name: enUS.feedbacks.form.bizDocType,
    });
    const docNoInput = within(fields).getByRole('textbox', {
      name: enUS.feedbacks.form.bizDocNo,
    });
    expect(typeSelect).toBeVisible();
    expect(docNoInput).toBeVisible();

    await userEvent.click(typeSelect);
    await userEvent.click(
      await screen.findByRole('option', { name: enUS.feedbacks.bizDocTypes.sales_order }),
    );
    await userEvent.type(docNoInput, '  SO-FORM-1  ');
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: enUS.feedbacks.form.content }),
      '带业务单号的反馈',
    );
    await userEvent.click(
      within(dialog).getByRole('button', { name: enUS.feedbacks.form.submit }),
    );

    await waitFor(() =>
      expect(
        api.mock.calls.some(
          ([call]) => call.method === 'POST' && call.path === 'quality/feedbacks',
        ),
      ).toBe(true),
    );
    const posted = api.mock.calls.find(
      ([call]) => call.method === 'POST' && call.path === 'quality/feedbacks',
    )![0].json as Record<string, unknown>;
    expect(posted).toMatchObject({
      bizDocType: 'sales_order',
      bizDocNo: 'SO-FORM-1',
    });
  });

  it('业务单号超过 64 个字符时在页面上拦下：不发请求并显示中文提示', async () => {
    permissions = fqcGrant('submit');
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks/mine')
        return { data: [], meta: { total: 0, page: 1, pageSize: 20 } };
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/new');
    const dialog = await screen.findByRole('dialog', { name: enUS.feedbacks.form.titleNew });
    const fields = within(dialog).getByTestId('feedback-form-fields');
    const docNoInput = within(fields).getByRole('textbox', {
      name: enUS.feedbacks.form.bizDocNo,
    });
    expect(docNoInput).toHaveAttribute('maxLength', '64');
    // maxLength 拦住输入框里敲入的超长值；这里绕过属性直接灌入 65 字符，验表单校验也守住。
    fireEvent.change(docNoInput, { target: { value: 'A'.repeat(65) } });
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: enUS.feedbacks.form.content }),
      '超长单号不应发出请求',
    );
    await userEvent.click(
      within(dialog).getByRole('button', { name: enUS.feedbacks.form.submit }),
    );
    expect(
      await within(dialog).findByText(enUS.feedbacks.form.bizDocNoTooLong),
    ).toBeVisible();
    expect(zhCN.feedbacks.form.bizDocNoTooLong).toBe('业务单号最多 64 个字符');
    expect(
      api.mock.calls.some(
        ([call]) => call.method === 'POST' && call.path === 'quality/feedbacks',
      ),
    ).toBe(false);
  });

  it('类型留空时单号照常可填并提交；两个都空时请求体不带值', async () => {
    permissions = fqcGrant('submit');
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks' && call.method === 'POST')
        return { data: row({ id: 'f-biz-none' }) };
      if (call.path === 'quality/feedbacks/mine')
        return { data: [], meta: { total: 0, page: 1, pageSize: 20 } };
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/new');
    const dialog = await screen.findByRole('dialog', { name: enUS.feedbacks.form.titleNew });
    const fields = within(dialog).getByTestId('feedback-form-fields');
    await userEvent.type(
      within(fields).getByRole('textbox', { name: enUS.feedbacks.form.bizDocNo }),
      'NO-TYPE-9',
    );
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: enUS.feedbacks.form.content }),
      '只有单号',
    );
    await userEvent.click(
      within(dialog).getByRole('button', { name: enUS.feedbacks.form.submit }),
    );
    await waitFor(() =>
      expect(
        api.mock.calls.some(
          ([call]) => call.method === 'POST' && call.path === 'quality/feedbacks',
        ),
      ).toBe(true),
    );
    const posted = api.mock.calls.find(
      ([call]) => call.method === 'POST' && call.path === 'quality/feedbacks',
    )![0].json as Record<string, unknown>;
    expect(posted.bizDocNo).toBe('NO-TYPE-9');
    expect(posted.bizDocType).toBeUndefined();
  });

  it('编辑态把清空的类型与单号显式发 null', async () => {
    permissions = fqcGrant('maintain');
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks/f-1' && call.method === 'PATCH')
        return { data: row() };
      if (call.path === 'quality/feedbacks/f-1')
        return {
          data: row({ bizDocType: 'sales_order', bizDocNo: 'SO-EDIT-1' }),
        };
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/f-1');
    const dialog = await screen.findByRole('dialog', {
      name: enUS.feedbacks.form.titleEdit,
    });
    const fields = await within(dialog).findByTestId('feedback-form-fields');
    const docNoInput = within(fields).getByRole('textbox', {
      name: enUS.feedbacks.form.bizDocNo,
    });
    expect(docNoInput).toHaveValue('SO-EDIT-1');
    await userEvent.clear(docNoInput);
    await userEvent.click(
      within(fields).getByRole('combobox', { name: enUS.feedbacks.form.bizDocType }),
    );
    await userEvent.click(
      await screen.findByRole('option', { name: enUS.feedbacks.form.bizDocTypeNone }),
    );
    await userEvent.click(
      within(dialog).getByRole('button', { name: enUS.feedbacks.form.save }),
    );
    await waitFor(() =>
      expect(
        api.mock.calls.some(
          ([call]) =>
            call.method === 'PATCH' && call.path === 'quality/feedbacks/f-1',
        ),
      ).toBe(true),
    );
    const patched = api.mock.calls.find(
      ([call]) => call.method === 'PATCH' && call.path === 'quality/feedbacks/f-1',
    )![0].json as Record<string, unknown>;
    expect(patched).toMatchObject({ bizDocType: null, bizDocNo: null });
  });

  it('列表有「业务单号」列并显示类型与单号', async () => {
    permissions = fqcGrant('maintain');
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks')
        return {
          data: [
            row({ id: 'f-list-biz', bizDocType: 'sales_order', bizDocNo: 'SO-LIST-9' }),
          ],
          meta: { total: 1, page: 1, pageSize: 20 },
        };
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks');
    expect(
      await screen.findByRole('columnheader', { name: enUS.feedbacks.list.bizDocNo }),
    ).toBeVisible();
    expect(
      await screen.findByText(
        `${enUS.feedbacks.bizDocTypes.sales_order} · SO-LIST-9`,
      ),
    ).toBeVisible();
  });

  it('手机卡片带「业务单号」列名与值', async () => {
    permissions = fqcGrant('submit');
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks/mine')
        return {
          data: [
            row({
              id: 'f-card-biz',
              customerName: 'Card Biz Co',
              bizDocType: 'purchase_order',
              bizDocNo: 'PO-CARD-1',
            }),
          ],
          meta: { total: 1, page: 1, pageSize: 20 },
        };
      return new Response(null, { status: 404 });
    };
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      await renderAt('/feedbacks');
      const title = await screen.findByText('Card Biz Co');
      const card = title.closest('[data-slot="record-card"]');
      expect(card, '手机视口要渲染卡片').not.toBeNull();
      const scope = within(card as HTMLElement);
      expect(scope.getByText(enUS.feedbacks.list.bizDocNo)).toBeVisible();
      expect(
        scope.getByText(
          `${enUS.feedbacks.bizDocTypes.purchase_order} · PO-CARD-1`,
        ),
      ).toBeVisible();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('只读详情显示业务单据类型与业务单号', async () => {
    permissions = fqcGrant('submit');
    answer = (call) => {
      if (call.path === 'authorization/permissions') return { data: permissions };
      if (call.path === 'quality/feedbacks/mine/f-1')
        return {
          data: row({ bizDocType: 'sales_return', bizDocNo: 'SR-DETAIL-1' }),
        };
      return new Response(null, { status: 404 });
    };
    await renderAt('/feedbacks/f-1');
    const dialog = await screen.findByRole('dialog', {
      name: enUS.feedbacks.form.titleEdit,
    });
    expect(await within(dialog).findByText(enUS.feedbacks.form.bizDocType)).toBeVisible();
    expect(
      within(dialog).getByText(enUS.feedbacks.bizDocTypes.sales_return),
    ).toBeVisible();
    expect(within(dialog).getByText(enUS.feedbacks.form.bizDocNo)).toBeVisible();
    expect(within(dialog).getByText('SR-DETAIL-1')).toBeVisible();
  });

  it('操作记录的两个字段名有中文词条与映射', () => {
    expect(CHANGE_FIELD_KEYS.bizDocType).toBe('operationLog.changeFields.bizDocType');
    expect(CHANGE_FIELD_KEYS.bizDocNo).toBe('operationLog.changeFields.bizDocNo');
    expect(zhCN.operationLog.changeFields.bizDocType).toBe('业务单据类型');
    expect(zhCN.operationLog.changeFields.bizDocNo).toBe('业务单号');
    expect(zhCN.operationLog.changeValues.salesOrder).toBe('销售订单');
    expect(zhCN.operationLog.changeValues.purchaseOrder).toBe('采购订单');
    expect(zhCN.operationLog.changeValues.receivableRecon).toBe('应收对账单');
    expect(zhCN.operationLog.changeValues.salesReturn).toBe('销售退货单');
    expect(enUS.operationLog.changeFields.bizDocType).toBe('Business document type');
    expect(enUS.operationLog.changeFields.bizDocNo).toBe('Business document no.');
  });
});
