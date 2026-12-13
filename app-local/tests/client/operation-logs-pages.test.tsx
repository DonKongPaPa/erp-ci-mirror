import { apiClientToken } from '@nocobase/app-client';
import { authenticationClientToken } from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { OperationLogPanel } from '../../client/components/erp/operation-log-panel.js';
import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';
import OperationLogsPage from '../../client/pages/settings/operation-logs.js';

/** R-079 页面片：假接口逐键照 operation-logs-schemas.ts，不比真服务端宽松。 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-28T08:00:00.000Z';
const OLD = '2026-11-27T08:00:00.000Z';

interface Log {
  readonly id: string;
  readonly at: string;
  readonly actor: { readonly actorId: string; readonly actorName: string };
  readonly docType: string;
  readonly docId: string | null;
  readonly docNo: string | null;
  readonly action: string;
  readonly changeSummary: unknown;
  readonly reason: string | null;
  readonly requestId: string;
}

const log = (id: string, at: string, overrides: Partial<Log> = {}): Log => ({
  id,
  at,
  actor: { actorId: 'u1', actorName: 'Sample Operator' },
  docType: 'purchaseOrders',
  docId: 'o1',
  docNo: `PO-${id}`,
  action: 'submit',
  changeSummary: null,
  reason: null,
  requestId: `req-${id}`,
  ...overrides,
});

const page = (
  items: readonly Log[],
  pageNumber = 1,
  pageSize = 20,
) => ({ items, total: items.length + 20, page: pageNumber, pageSize });

const namespace = '@nocobase/operation-logs-test';
const namespaces = {
  [namespace]: {
    'en-US': async () => ({ default: enUS }),
    'zh-CN': async () => ({ default: zhCN }),
  },
};
const options = { namespace, namespaces };

let forcedStatus: number | undefined;
let firstPage: ReturnType<typeof page>;
let secondPage: ReturnType<typeof page>;
let permissions: AuthorizationSnapshot;
const api = vi.fn((call: ApiCall) => {
  if (call.path === 'authorization/permissions') return { data: permissions };
  if (call.path.startsWith('operation-logs/')) {
    if (forcedStatus !== undefined)
      return new Response(null, { status: forcedStatus });
    return call.query?.page === '2' ? secondPage : firstPage;
  }
  if (call.path === 'person-options') {
    const q = String(call.query?.q ?? '').toLowerCase();
    const userId = String(call.query?.userId ?? '');
    const matches =
      (q !== '' && 'sample operator'.includes(q)) || userId === 'u1';
    const items = matches
      ? [
          {
            userId: 'u1',
            name: 'Sample Operator',
            departmentId: null,
            departmentName: null,
          },
        ]
      : [];
    return { items, total: items.length };
  }
  return new Response(null, { status: 404 });
});
const getSession = vi.fn(async () => ({ data: null }));

const base: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'operationLogs' },
      actions: ['query'],
    },
    {
      resource: { type: 'composite', id: 'bizOptions' },
      actions: ['view'],
    },
  ],
};

function callsOf(pathPart: string): ApiCall[] {
  return api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.path.includes(pathPart));
}

async function renderPanel() {
  return renderWithApp(
    <OperationLogPanel docType='purchaseOrders' docId='o1' />,
    { ...options, fetch: answerApi(api) },
  );
}

async function renderGlobal(
  locale: 'en-US' | 'zh-CN' = 'en-US',
  route = '/settings/operation-logs',
) {
  permissions = base;
  return renderWithApp(<OperationLogsPage />, {
    ...options,
    locale,
    route,
    fetch: answerApi(api),
    services: (app) => {
      app.container.instance(authenticationClientToken, { getSession });
      app.container.singleton(
        authorizationClientToken,
        (resolver) =>
          new AuthorizationClient(resolver.resolve(apiClientToken)),
      );
    },
  });
}

describe('operation log panel (R-079)', () => {
  beforeEach(() => {
    api.mockClear();
    forcedStatus = undefined;
    firstPage = page([
      log('new', NOW, {
        action: 'submit',
        changeSummary: {
          changed: [
            { field: 'remark', before: 'BeforeText', after: 'AfterText' },
          ],
        },
        reason: 'BecauseText',
      }),
      log('old', OLD, {
        action: 'update',
        changeSummary: { changed: [{ field: 'password', changed: true }] },
      }),
    ]);
    secondPage = page([log('older', OLD)]);
  });

  it('renders rows in the order the server returned (newest first)', async () => {
    await renderPanel();
    // 先等到真的有时间线节点，再查顺序；只等骨架会让断言落空。
    await screen.findByText('PO-new', {}, WAIT);
    const items = Array.from(
      document.querySelectorAll('[data-slot="operation-log-item"]'),
    );
    const texts = items.map((item) => item.textContent ?? '');
    const newest = texts.findIndex((text) => text.includes('PO-new'));
    const oldest = texts.findIndex((text) => text.includes('PO-old'));
    expect(newest).toBeGreaterThan(-1);
    expect(oldest).toBeGreaterThan(newest);
    expect(callsOf('operation-logs/doc/purchaseOrders/o1')).toHaveLength(1);
    expect(callsOf('operation-logs/doc/purchaseOrders/o1')[0].query).toMatchObject({
      page: '1',
      pageSize: '20',
    });
  });

  it('shows before/after values and only a changed marker for changed:true entries', async () => {
    await renderPanel();
    expect(await screen.findByText(/BeforeText.*AfterText/u, {}, WAIT)).toBeVisible();
    expect(
      screen.getByText(new RegExp(enUS.operationLog.changed, 'u')),
    ).toBeVisible();
    expect(screen.queryByText(/password: (BeforeText|AfterText)/u)).toBeNull();
    expect(screen.getAllByText('Sample Operator').length).toBeGreaterThan(0);
    expect(screen.queryByText('u1')).toBeNull();
  });

  it('requests the next page and shows its rows', async () => {
    const user = userEvent.setup();
    await renderPanel();
    expect(await screen.findByText('PO-new', {}, WAIT)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Go to next page' }));
    await waitFor(() => expect(screen.getByText('PO-older')).toBeVisible(), WAIT);
    await waitFor(
      () =>
        expect(
          callsOf('operation-logs/doc/purchaseOrders/o1').filter(
            (call) => call.query?.page === '2',
          ),
        ).toHaveLength(1),
      WAIT,
    );
    expect(screen.queryByText('PO-new')).toBeNull();
  });

  it.each([403, 404])(
    'shows only one explanation on %i and never any record content',
    async (status) => {
      forcedStatus = status;
      await renderPanel();
      const expected =
        status === 403
          ? enUS.operationLog.forbidden
          : enUS.operationLog.notFound;
      expect(await screen.findByText(expected, {}, WAIT)).toBeVisible();
      expect(screen.queryByText('PO-new')).toBeNull();
      expect(screen.queryByText('PO-old')).toBeNull();
      expect(screen.queryByText('Sample Operator')).toBeNull();
      expect(screen.queryByText('BeforeText')).toBeNull();
      expect(screen.queryByText('BecauseText')).toBeNull();
      expect(
        document.querySelector('[data-slot="operation-log-item"]'),
      ).toBeNull();
    },
  );
});

describe('global operation log query page (R-079)', () => {
  beforeEach(() => {
    api.mockClear();
    forcedStatus = undefined;
    firstPage = page([log('g1', NOW, { docType: 'purchaseOrders' })]);
    secondPage = page([log('g2', OLD)]);
  });

  it('gates the request on operationLogs.query and lists only actor id and name', async () => {
    await renderGlobal();
    expect(await screen.findByText('PO-g1', {}, WAIT)).toBeVisible();
    expect(screen.getByText('u1')).toBeVisible();
    expect(screen.getByText('Sample Operator')).toBeVisible();
    expect(screen.queryByText(/@/u)).toBeNull();
    const queryCall = callsOf('operation-logs/query')[0];
    expect(queryCall.query).toMatchObject({ page: '1', pageSize: '20' });
  });

  it('filters by the chosen actor with only id and name in the picker', async () => {
    const user = userEvent.setup();
    await renderGlobal();
    // 先等到列表落定，确保权限已加载、选人控件是可用的。
    await screen.findByText('PO-g1', {}, WAIT);
    await user.click(
      await screen.findByRole('combobox', {
        name: enUS.operationLog.fields.actor,
      }, WAIT),
    );
    // 服务端搜索：先输入姓名，再选。
    await user.type(
      await screen.findByPlaceholderText(enUS.erp.archiveSelect.search, {}, WAIT),
      'Sample',
    );
    await user.click(
      await screen.findByRole('option', { name: 'Sample Operator' }, WAIT),
    );
    await waitFor(
      () =>
        expect(
          callsOf('operation-logs/query').some(
            (call) => call.query.actorId === 'u1',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(screen.queryByText(/@/u)).toBeNull();
  });

  it('restores the actor name from the id in the URL without enumerating people', async () => {
    await renderGlobal(
      'en-US',
      '/settings/operation-logs?actorId=u1',
    );
    expect(await screen.findByText('PO-g1', {}, WAIT)).toBeVisible();
    const picker = await screen.findByRole('combobox', {
      name: enUS.operationLog.fields.actor,
    }, WAIT);
    await waitFor(
      () => expect(picker).toHaveTextContent('Sample Operator'),
      WAIT,
    );
    expect(picker).not.toHaveTextContent('u1');
    // 回显用显式 userId 取一次；不带 q、也不带 userId 的枚举一条都不能有。
    const personCalls = callsOf('person-options');
    expect(personCalls.length).toBeGreaterThan(0);
    // D1：回显请求的 pageSize 必须与端点上限一致（20），不能落回默认的 100。
    expect(
      personCalls.every((call) => call.query.pageSize === '20'),
    ).toBe(true);
    expect(
      personCalls.every((call) => String(call.query?.userId ?? '') !== ''),
    ).toBe(true);
    expect(personCalls.every((call) => String(call.query?.q ?? '') === '')).toBe(
      true,
    );
  });

  it('filters by document type from a select whose labels are human names and whose values are codes', async () => {
    const user = userEvent.setup();
    await renderGlobal();
    expect(await screen.findByText('PO-g1', {}, WAIT)).toBeVisible();
    expect(
      screen.queryByRole('textbox', {
        name: enUS.operationLog.fields.docType,
      }),
    ).toBeNull();
    const combo = screen.getByRole('combobox', {
      name: enUS.operationLog.fields.docType,
    });
    await user.click(combo);
    expect(
      await screen.findByRole(
        'option',
        { name: enUS.operationLog.allDocTypes },
        WAIT,
      ),
    ).toBeVisible();
    await user.click(
      await screen.findByRole(
        'option',
        { name: enUS.operationLog.docTypes.salesOrders },
        WAIT,
      ),
    );
    await waitFor(
      () =>
        expect(
          callsOf('operation-logs/query').some(
            (call) => call.query.docType === 'salesOrders',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(combo).toHaveTextContent(enUS.operationLog.docTypes.salesOrders);
  });

  it('filters by action from a select showing a Chinese action name and submitting the code', async () => {
    const user = userEvent.setup();
    await renderGlobal('zh-CN');
    expect(await screen.findByText('PO-g1', {}, WAIT)).toBeVisible();
    expect(
      screen.queryByRole('textbox', { name: zhCN.operationLog.fields.action }),
    ).toBeNull();
    const combo = screen.getByRole('combobox', {
      name: zhCN.operationLog.fields.action,
    });
    await user.click(combo);
    expect(
      await screen.findByRole(
        'option',
        { name: zhCN.operationLog.allActions },
        WAIT,
      ),
    ).toBeVisible();
    await user.click(
      await screen.findByRole(
        'option',
        { name: zhCN.operationLog.actions.void },
        WAIT,
      ),
    );
    await waitFor(
      () =>
        expect(
          callsOf('operation-logs/query').some(
            (call) => call.query.action === 'void',
          ),
        ).toBe(true),
      WAIT,
    );
    expect(combo).toHaveTextContent(zhCN.operationLog.actions.void);
  });

  it('shows the OperationLog fields in a timeline item, with no table headers', async () => {
    await renderGlobal();
    expect(await screen.findByText('PO-g1', {}, WAIT)).toBeVisible();
    expect(screen.queryAllByRole('columnheader')).toHaveLength(0);
    const item = document.querySelector('[data-slot="operation-log-item"]');
    expect(item).not.toBeNull();
    const text = item?.textContent ?? '';
    expect(text).toContain(enUS.operationLog.docTypes.purchaseOrders);
    expect(text).toContain('u1');
    expect(text).toContain('Sample Operator');
    expect(text).toContain('PO-g1');
    // 变更明细与原因都是 null，两处仍各留一个破折号占位，不丢信息。
    expect((text.match(/—/gu) ?? []).length).toBe(2);
  });
});
