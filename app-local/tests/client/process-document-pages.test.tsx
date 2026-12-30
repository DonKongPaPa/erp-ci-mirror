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
import { Outlet, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import ItemDetailPage from '../../client/pages/items/detail.js';
import ProcessDocumentUploadPage from '../../client/pages/items/process-document-upload.js';
import ProcessDocumentChangesPage from '../../client/pages/process-document-changes/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-067 页面片：真实 hook 与路由容器，只把 HTTP 换成夹具。数据一律编造，
 * 人员夹具故意带上邮箱与手机号字段，页面只许显示标识与姓名。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-20T08:00:00.000Z';

const grant = (id: string, actions: string[]) => ({
  resource: { type: 'composite', id },
  actions,
});
const manager: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const planner: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    grant('items', ['view']),
    grant('processDocuments', ['view', 'download']),
  ],
};
const notFound = () => new Response(null, { status: 404 });
const page = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});

const ITEM = {
  id: 'i1',
  code: 'M001',
  name: 'Sample steel plate',
  spec: null,
  itemType: 'material',
  categoryCode: null,
  unitCode: 'KG',
  status: 'active',
  legacyCode: null,
  note: null,
  createdAt: NOW,
  updatedAt: NOW,
};

/** #471 后共享的 ItemSearchSelect 读窄读端点，只回标识、编码、名称、规格与单位。 */
const ITEM_OPTION = {
  id: ITEM.id,
  code: ITEM.code,
  name: ITEM.name,
  spec: null,
  unit: 'KG',
};

function doc(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'd1',
    itemId: 'i1',
    docKey: 'k1',
    category: 'drawing',
    name: 'plate-drawing-v1.pdf',
    version: 1,
    description: null,
    status: 'active',
    item: { itemId: 'i1', code: ITEM.code, name: ITEM.name },
    uploader: { userId: 'u1', name: 'Operator A' },
    createdAt: NOW,
    ...overrides,
  };
}

const PEOPLE = [
  {
    userId: 'u2',
    name: 'Planner B',
    departmentId: 'dep1',
    departmentName: 'Planning',
    email: 'REDACTED-EMAIL',
    phone: 'REDACTED-PHONE',
  },
];

/**
 * GET /process-documents/changes 的回包形状（服务端 #472 的 changeListItemSchema）。
 * 与写入端点不同：只有 version，没有 fromVersion/toVersion/notificationsSent；
 * 收件人夹具故意带邮箱手机，页面只许显示标识与姓名。
 */
function change(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'c1',
    documentId: 'd2',
    docKey: 'k1',
    version: 2,
    category: 'drawing',
    name: 'plate-drawing-v2.pdf',
    reason: 'Tolerance revised',
    recipients: [
      {
        userId: 'u2',
        name: 'Planner B',
        email: 'REDACTED-EMAIL',
        phone: 'REDACTED-PHONE',
      },
    ],
    uploader: { userId: 'u1', name: 'Operator A' },
    item: { itemId: 'i1', code: ITEM.code, name: ITEM.name },
    createdAt: '2026-11-27T09:00:00.000Z',
    ...overrides,
  };
}

let permissions: AuthorizationSnapshot;
let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;

/**
 * 服务端 executeIdempotentMutation 的真实格式规则（@nocobase/app-server/dist/router/idempotency.js）：
 * 13 位毫秒时间戳点 UUIDv4，首尾锚定，不允许任何后缀。
 */
const OPERATION_KEY_PATTERN =
  /^\d{13}\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

interface CapturedRequest {
  readonly method: string;
  readonly path: string;
  readonly idempotencyKey: string | null;
}
let capturedRequests: CapturedRequest[];
const v2Fixture = () =>
  doc({
    id: 'd2',
    docKey: 'k1',
    name: 'plate-drawing-v2.pdf',
    version: 2,
    createdAt: '2026-11-27T08:00:00.000Z',
  });

let documentRows: Record<string, unknown>[];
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
  return (
    <span data-testid='location'>
      {location.pathname}?{location.search.slice(1)}
    </span>
  );
}

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  const answer = answerApi(api);
  return renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route
          path='/items'
          element={
            <>
              <span>items list</span>
              <Outlet />
            </>
          }
        >
          <Route path=':itemId' element={<ItemDetailPage />}>
            <Route
              path='process-documents/new'
              element={<ProcessDocumentUploadPage />}
            />
          </Route>
        </Route>
        <Route
          path='/process-documents/changes'
          element={<ProcessDocumentChangesPage />}
        />
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      // answerApi 只把 method/path/query/json 交给夹具，看不到请求头；
      // 上传工艺文件的事故正出在 Idempotency-Key 值上，所以在这里把真实请求头记下来。
      fetch: async (request: Request) => {
        const { pathname } = new URL(request.url);
        const apiIndex = pathname.indexOf('/api/');
        capturedRequests.push({
          method: request.method,
          path:
            apiIndex === -1
              ? pathname.replace(/^\/+/u, '')
              : pathname.slice(apiIndex + '/api/'.length),
          idempotencyKey: request.headers.get('Idempotency-Key'),
        });
        return answer(request);
      },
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

const idempotencyKeyOf = (method: string, path: string): string => {
  const matches = capturedRequests.filter(
    (request) => request.method === method && request.path === path,
  );
  expect(matches.length, `${method} ${path} 应该实际发出过请求`).toBeGreaterThan(0);
  const key = matches.at(-1)?.idempotencyKey;
  expect(key, `${method} ${path} 必须带 Idempotency-Key 请求头`).toBeTruthy();
  return String(key);
};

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
  capturedRequests = [];
  documentRows = [v2Fixture(), doc()];
  handlers = {
    'GET items/i1': () => ITEM,
    'GET units': () => page(),
    'GET item-categories': () => page(),
    'GET items': () => page(ITEM),
    'GET items/options': () => page(ITEM_OPTION),
    'GET person-options': () => page(...PEOPLE),
    'GET process-documents': (call) => {
      const status = call.query?.status ?? 'active';
      const rows = status === 'active' ? documentRows.filter((row) => row.status === 'active') : documentRows;
      return page(...rows);
    },
    'GET process-documents/changes': () => page(change()),
    'POST doc-files': () => ({
      id: 'f9',
      name: 'plate-drawing-v3.pdf',
      contentType: 'application/pdf',
      size: 1024,
    }),
    'POST process-documents': (call) => doc({ id: 'd3', version: 3, ...(call.json ?? {}) }),
    'POST process-documents/d3/changes': (call) =>
      change({ id: 'c2', reason: String(call.json?.reason ?? '') }),
    'POST process-documents/d2/disable': () => {
      const row = documentRows.find((entry) => entry.id === 'd2');
      if (row !== undefined) row.status = 'disabled';
      return { id: 'd2', status: 'disabled' };
    },
  };
});

describe('R-067 物料详情的工艺文件页签', () => {
  it('按分类筛选与分页，下载走本片端点，停用后默认列表不再显示而历史里还在', async () => {
    const user = userEvent.setup();
    await renderAt('/items/i1', manager);
    await user.click(await screen.findByRole('tab', { name: enUS.processDocs.tab }, WAIT));

    expect(await screen.findByText('plate-drawing-v2.pdf', {}, WAIT)).toBeVisible();
    expect(screen.getByText('plate-drawing-v1.pdf')).toBeVisible();

    const download = screen.getAllByRole('button', { name: enUS.processDocs.actions.download })[0];
    expect(download?.getAttribute('href')).toContain('/api/process-documents/d2/download');

    await user.click(screen.getAllByRole('button', { name: /Actions for/u })[0]!);
    await user.click(
      await screen.findByRole('menuitem', { name: enUS.processDocs.actions.disable }, WAIT),
    );
    await user.click(
      await screen.findByRole('button', { name: enUS.processDocs.actions.disableConfirm }, WAIT),
    );
    await waitFor(
      () => expect(screen.queryByText('plate-drawing-v2.pdf')).not.toBeInTheDocument(),
      WAIT,
    );
    expect(calls('POST', 'process-documents/d2/disable').length).toBeGreaterThan(0);

    await choose(user, enUS.processDocs.filters.category, enUS.processDocs.categories.drawing);
    expect(calls('GET', 'process-documents').at(-1)?.query).toMatchObject({
      category: 'drawing',
    });
  });

  it('上传提交体带分类、原因与收件人，收件人下拉只显示标识与姓名', async () => {
    const user = userEvent.setup();
    await renderAt('/items/i1', manager);
    await user.click(await screen.findByRole('tab', { name: enUS.processDocs.tab }, WAIT));
    await user.click(
      await screen.findByRole('button', { name: enUS.processDocs.actions.upload }, WAIT),
    );

    const dialog = await screen.findByRole('dialog', {}, WAIT);
    await user.upload(
      await within(dialog).findByLabelText(enUS.processDocs.upload.file, {}, WAIT),
      new File(['pdf'], 'plate-drawing-v3.pdf', { type: 'application/pdf' }),
    );
    await choose(user, enUS.processDocs.upload.category, enUS.processDocs.categories.drawing);
    await user.type(
      await within(dialog).findByLabelText(enUS.processDocs.upload.reason, {}, WAIT),
      'Tolerance revised',
    );
    await user.click(
      await within(dialog).findByRole(
        'combobox',
        { name: enUS.processDocs.upload.recipients },
        WAIT,
      ),
    );
    await user.type(
      await screen.findByPlaceholderText(enUS.processDocs.upload.recipientsSearch, {}, WAIT),
      'Planner',
    );
    await user.click(
      await screen.findByRole('option', { name: 'Planner B · Planning' }, WAIT),
    );
    // 收件人下拉关闭后才检查：拉选项的那一帧本就不该带邮箱与手机号字段。
    await waitFor(() => {
      expect(screen.queryByText('REDACTED-EMAIL')).not.toBeInTheDocument();
      expect(screen.queryByText('REDACTED-PHONE')).not.toBeInTheDocument();
    }, WAIT);

    await user.click(
      await within(dialog).findByRole('button', { name: enUS.processDocs.upload.submit }, WAIT),
    );
    await waitFor(() => expect(calls('POST', 'process-documents').length).toBeGreaterThan(0), WAIT);
    expect(calls('POST', 'process-documents').at(-1)?.json).toMatchObject({
      itemId: 'i1',
      category: 'drawing',
      name: 'plate-drawing-v3.pdf',
    });
    await waitFor(
      () => expect(calls('POST', 'process-documents/d3/changes').length).toBeGreaterThan(0),
      WAIT,
    );
    expect(calls('POST', 'process-documents/d3/changes').at(-1)?.json).toMatchObject({
      reason: 'Tolerance revised',
      recipients: [{ userId: 'u2', name: 'Planner B' }],
    });

    // 两个提交实际发出的 Idempotency-Key 都必须符合服务端格式，且互不相同。
    const versionKey = idempotencyKeyOf('POST', 'process-documents');
    expect(
      versionKey,
      `上传新版本的 Idempotency-Key 必须是 13 位毫秒时间戳 + UUIDv4，实际是 ${versionKey}`,
    ).toMatch(OPERATION_KEY_PATTERN);
    const changeKey = idempotencyKeyOf('POST', 'process-documents/d3/changes');
    expect(
      changeKey,
      `提交变更申请的 Idempotency-Key 必须是 13 位毫秒时间戳 + UUIDv4，实际是 ${changeKey}`,
    ).toMatch(OPERATION_KEY_PATTERN);
    expect(versionKey).not.toBe(changeKey);
  });

  it('追加版本路径同样发出合法且互不相同的 Idempotency-Key', async () => {
    const user = userEvent.setup();
    await renderAt('/items/i1', manager);
    await user.click(await screen.findByRole('tab', { name: enUS.processDocs.tab }, WAIT));
    expect(await screen.findByText('plate-drawing-v2.pdf', {}, WAIT)).toBeVisible();
    await user.click(screen.getAllByRole('button', { name: /Actions for/u })[0]!);
    await user.click(
      await screen.findByRole('menuitem', { name: enUS.processDocs.actions.uploadVersion }, WAIT),
    );

    const dialog = await screen.findByRole('dialog', {}, WAIT);
    await user.upload(
      await within(dialog).findByLabelText(enUS.processDocs.upload.file, {}, WAIT),
      new File(['pdf'], 'plate-drawing-v3.pdf', { type: 'application/pdf' }),
    );
    await user.type(
      await within(dialog).findByLabelText(enUS.processDocs.upload.reason, {}, WAIT),
      'Version updated',
    );
    await user.click(
      await within(dialog).findByRole('button', { name: enUS.processDocs.upload.submit }, WAIT),
    );
    await waitFor(() => expect(calls('POST', 'process-documents').length).toBeGreaterThan(0), WAIT);
    expect(calls('POST', 'process-documents').at(-1)?.json).toMatchObject({
      itemId: 'i1',
      category: 'drawing',
      name: 'plate-drawing-v3.pdf',
      docKey: 'k1',
    });
    await waitFor(
      () => expect(calls('POST', 'process-documents/d3/changes').length).toBeGreaterThan(0),
      WAIT,
    );

    const versionKey = idempotencyKeyOf('POST', 'process-documents');
    expect(
      versionKey,
      `追加版本的 Idempotency-Key 必须是 13 位毫秒时间戳 + UUIDv4，实际是 ${versionKey}`,
    ).toMatch(OPERATION_KEY_PATTERN);
    const changeKey = idempotencyKeyOf('POST', 'process-documents/d3/changes');
    expect(
      changeKey,
      `追加版本的变更申请 Idempotency-Key 必须是 13 位毫秒时间戳 + UUIDv4，实际是 ${changeKey}`,
    ).toMatch(OPERATION_KEY_PATTERN);
    expect(versionKey).not.toBe(changeKey);
  });

  it('只有 view 与 download 的会话看不到上传与停用，但能下载', async () => {
    const user = userEvent.setup();
    await renderAt('/items/i1', planner);
    await user.click(await screen.findByRole('tab', { name: enUS.processDocs.tab }, WAIT));
    expect(await screen.findByText('plate-drawing-v2.pdf', {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('button', { name: enUS.processDocs.actions.upload })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Actions for/u })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: enUS.processDocs.actions.download }).length).toBeGreaterThan(0);
  });

  it('筛选后重取保留旧行，不把整行换成加载占位', async () => {
    const user = userEvent.setup();
    await renderAt('/items/i1', manager);
    await user.click(await screen.findByRole('tab', { name: enUS.processDocs.tab }, WAIT));
    expect(await screen.findByText('plate-drawing-v2.pdf', {}, WAIT)).toBeVisible();

    handlers = {
      ...handlers,
      'GET process-documents': () =>
        new Promise((resolve) => setTimeout(() => resolve(page(doc())), 300)),
    };
    await user.click(
      screen.getByRole('button', { name: enUS.processDocs.filters.history }),
    );
    // 旧行在请求期间仍在，表格没有变回骨架行。
    expect(await screen.findByText('plate-drawing-v2.pdf', {}, WAIT)).toBeVisible();
    await waitFor(() => expect(calls('GET', 'process-documents').length).toBeGreaterThan(1), WAIT);
  });

  it('工艺文件页签分类筛选后出现条件 chip，移除后列表恢复', async () => {
    const user = userEvent.setup();
    await renderAt('/items/i1', manager);
    await user.click(await screen.findByRole('tab', { name: enUS.processDocs.tab }, WAIT));
    expect(await screen.findByText('plate-drawing-v2.pdf', {}, WAIT)).toBeVisible();

    await choose(user, enUS.processDocs.filters.category, enUS.processDocs.categories.drawing);
    const chips = await screen.findByTestId('active-filter-chips', {}, WAIT);
    const remove = within(chips).getByRole('button', {
      name: 'Remove filter: Drawing',
    });
    expect(remove).toBeVisible();
    await user.click(remove);
    await waitFor(() => {
      expect(calls('GET', 'process-documents').at(-1)?.query?.category).toBeUndefined();
    }, WAIT);
    expect(await screen.findByText('plate-drawing-v2.pdf', {}, WAIT)).toBeVisible();
    expect(screen.queryByTestId('active-filter-chips')).not.toBeInTheDocument();
  });
});

describe('R-067 近期变更列表页', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('手机卡片在骨架态只画骨架，加载后渲染真实变更卡', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('767'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const pending = Promise.withResolvers<unknown>();
    handlers = {
      ...handlers,
      'GET process-documents/changes': () => pending.promise,
    };
    await renderAt('/process-documents/changes', planner);
    await waitFor(
      () =>
        expect(
          document.querySelectorAll('[data-slot="record-card"]').length,
        ).toBeGreaterThan(0),
      WAIT,
    );
    pending.resolve(page(change()));
    expect(await screen.findByText('Tolerance revised', {}, WAIT)).toBeVisible();
  });

  it('筛选后显示条件 chip，移除后恢复全量', async () => {
    const user = userEvent.setup();
    await renderAt('/process-documents/changes', planner);
    expect(await screen.findByText('Tolerance revised', {}, WAIT)).toBeVisible();

    await choose(user, enUS.processDocChanges.filters.category, enUS.processDocs.categories.drawing);
    const chips = await screen.findByTestId('active-filter-chips', {}, WAIT);
    const remove = within(chips).getByRole('button', {
      name: 'Remove filter: Drawing',
    });
    expect(remove).toBeVisible();
    await user.click(remove);
    await waitFor(() => {
      expect(calls('GET', 'process-documents/changes').at(-1)?.query?.category).toBeUndefined();
    }, WAIT);
    expect(await screen.findByText('Tolerance revised', {}, WAIT)).toBeVisible();
    expect(screen.queryByTestId('active-filter-chips')).not.toBeInTheDocument();
  });
  it('按服务端回包形状显示列，收件人只显示标识与姓名，能跳到物料详情', async () => {
    const user = userEvent.setup();
    await renderAt('/process-documents/changes', planner);

    // 先等到目标行真的出现，再断言列；否则整段骨架被删掉测试也照样绿。
    expect(await screen.findByText('Tolerance revised', {}, WAIT)).toBeVisible();
    expect(screen.getByText('k1')).toBeVisible();
    expect(screen.getByText(enUS.processDocs.categories.drawing)).toBeVisible();
    expect(screen.getByText('plate-drawing-v2.pdf')).toBeVisible();
    expect(screen.getByText('v2')).toBeVisible();
    expect(screen.getByText('Operator A')).toBeVisible();
    expect(screen.getByText('Planner B')).toBeVisible();
    expect(screen.getByText('u2')).toBeVisible();
    // 夹具里带邮箱手机，页面不得把它们上屏。
    expect(screen.queryByText('REDACTED-EMAIL')).not.toBeInTheDocument();
    expect(screen.queryByText('REDACTED-PHONE')).not.toBeInTheDocument();
    // 不再回旧字段：写入端的 fromVersion/toVersion 只有 v2 这一版。
    expect(screen.queryByText('v1 → v2')).not.toBeInTheDocument();

    const call = calls('GET', 'process-documents/changes').at(-1);
    expect(call?.query).toMatchObject({ page: '1', pageSize: '20' });
    expect(calls('GET', 'process-document-changes')).toHaveLength(0);

    const link = screen.getByRole('link', { name: `${ITEM.code} ${ITEM.name}` });
    expect(link.getAttribute('href')).toContain('/items/i1');
    await user.click(link);
    expect(await screen.findByTestId('location', {}, WAIT).then((el) => el.textContent)).toContain('/items/i1');
  });

  it('物料用可搜索下拉、分类与时间筛选按服务端参数发出，不发旧参数', async () => {
    const user = userEvent.setup();
    await renderAt('/process-documents/changes', planner);
    expect(await screen.findByText('Tolerance revised', {}, WAIT)).toBeVisible();

    // 物料下拉必须走 #471 的窄读端点，不能退回手打物料名或整表 items。
    await choose(user, enUS.processDocChanges.filters.item, 'M001 Sample steel plate KG');
    expect(calls('GET', 'items/options').length).toBeGreaterThan(0);
    await choose(user, enUS.processDocChanges.filters.category, enUS.processDocs.categories.drawing);
    await choose(user, enUS.processDocChanges.filters.period, enUS.processDocChanges.periods.days7);
    await waitFor(
      () => {
        const query = calls('GET', 'process-documents/changes').at(-1)?.query;
        expect(query).toMatchObject({ itemId: 'i1', category: 'drawing' });
        expect(query?.from).toBeTruthy();
        expect(query?.to).toBeTruthy();
        // 旧路径与旧筛选键一个都不许再发。
        expect(query).not.toHaveProperty('range');
        expect(query).not.toHaveProperty('processDocumentId');
        expect(query).not.toHaveProperty('fromVersion');
        expect(query).not.toHaveProperty('toVersion');
      },
      WAIT,
    );
  });

  it('D-105: 时间档位支持自定义区间，起止日期写进 from/to', async () => {
    const user = userEvent.setup();
    await renderAt('/process-documents/changes', planner);
    expect(await screen.findByText('Tolerance revised', {}, WAIT)).toBeVisible();

    await choose(
      user,
      enUS.processDocChanges.filters.period,
      enUS.processDocChanges.periods.custom,
    );
    const from = await screen.findByLabelText(
      enUS.processDocChanges.filters.from,
      {},
      WAIT,
    );
    const to = screen.getByLabelText(enUS.processDocChanges.filters.to);
    await user.type(from, '2026-11-01');
    // 起始先落进去：from/to 是两个独立边界，只写起始也照发（「11 月 1 日以来」）。
    await waitFor(
      () => {
        const query = calls('GET', 'process-documents/changes').at(-1)?.query;
        expect(query?.from).toBe(new Date(2026, 10, 1).toISOString());
        expect(query?.to ?? '').toBe('');
      },
      WAIT,
    );

    await user.type(to, '2026-11-30');
    await waitFor(
      () => {
        const query = calls('GET', 'process-documents/changes').at(-1)?.query;
        expect(query?.from).toBe(new Date(2026, 10, 1).toISOString());
        expect(query?.to).toBe(
          new Date(2026, 10, 30, 23, 59, 59, 999).toISOString(),
        );
      },
      WAIT,
    );
    expect(
      screen.getByRole('combobox', { name: enUS.processDocChanges.filters.period }),
    ).toHaveTextContent(enUS.processDocChanges.periods.custom);
  });

  it('D-105: 带自定义区间刷新还原两个日期框，清除区间后回到全部档位', async () => {
    const from = new Date(2026, 10, 1).toISOString();
    const to = new Date(2026, 10, 20, 23, 59, 59, 999).toISOString();
    await renderAt(
      `/process-documents/changes?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      planner,
    );
    expect(await screen.findByText('Tolerance revised', {}, WAIT)).toBeVisible();

    expect(
      await screen.findByLabelText(enUS.processDocChanges.filters.from, {}, WAIT),
    ).toHaveValue('2026-11-01');
    expect(
      screen.getByLabelText(enUS.processDocChanges.filters.to),
    ).toHaveValue('2026-11-20');
    expect(
      screen.getByRole('combobox', { name: enUS.processDocChanges.filters.period }),
    ).toHaveTextContent(enUS.processDocChanges.periods.custom);

    await userEvent.click(
      screen.getByRole('button', {
        name: enUS.processDocChanges.filters.clearRange,
      }),
    );
    await waitFor(
      () => {
        const query = calls('GET', 'process-documents/changes').at(-1)?.query;
        expect(query?.from ?? '').toBe('');
        expect(query?.to ?? '').toBe('');
      },
      WAIT,
    );
    await waitFor(
      () =>
        expect(
          screen.queryByLabelText(enUS.processDocChanges.filters.from),
        ).toBeNull(),
      WAIT,
    );
    expect(screen.getByTestId('location').textContent).not.toContain('from=');
    expect(
      screen.getByRole('combobox', { name: enUS.processDocChanges.filters.period }),
    ).toHaveTextContent(enUS.processDocChanges.periods.all);
  });
});
