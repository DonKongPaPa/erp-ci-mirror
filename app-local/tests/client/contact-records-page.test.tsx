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
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactElement } from 'react';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import { ContactRecordsClient } from '../../client/pages/contact-records/client.js';
import { ContactRecordsPanel } from '../../client/pages/contact-records/panel.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * 复刻补齐第 3 条：客户详情的联系记录页签。真实的应用 hook；只把 HTTP 换成夹具。
 */
const T = 15_000;
const WAIT = { timeout: T };
const permissions: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'customerContactRecords' }, actions: ['view', 'create'] },
  ],
};
const notFound = () => new Response(null, { status: 404 });

const record = (overrides: Record<string, unknown> = {}) => ({
  id: 'r1',
  customerId: 'c1',
  contactAt: '2026-12-01T02:00:00.000Z',
  nextContactAt: null,
  methodCode: 'CALL',
  contactPerson: 'Sample person',
  content: 'Sample conversation',
  createdAt: '2026-12-01T02:00:00.000Z',
  updatedAt: '2026-12-01T02:00:00.000Z',
  customer: {
    id: 'c1', code: 'CU-0001', name: 'Sample Buyer Co.',
    groupCode: null, levelCode: null, salesperson: null,
  },
  addUserName: 'Sample Admin',
  ...overrides,
});

let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

function Panel(): ReactElement {
  return <ContactRecordsPanel customerId='c1' canCreate />;
}

async function renderPanel() {
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/customers/c1' element={<Panel />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route: '/customers/c1',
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

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = (call) => {
    if (call.method === 'GET' && call.path === 'customers/c1/contact-records')
      return { items: [record()], total: 1, page: 1, pageSize: 20 };
    if (call.method === 'GET' && call.path === 'biz-dict/entries')
      return {
        items: [{ code: 'CALL', name: 'Phone call', status: 'active' }],
        total: 1, page: 1, pageSize: 100,
      };
    if (call.method === 'POST' && call.path === 'customers/c1/contact-records')
      return record({ id: 'r2', content: String((call.json as { content?: string })?.content ?? '') });
    return notFound();
  };
});

afterEach(() => vi.unstubAllGlobals());

describe('客户详情「联系记录」页签', () => {
  it('建记录请求带「毫秒时间戳 + UUIDv4」的幂等键', async () => {
    const request = vi.fn(async () => record());
    const client = new ContactRecordsClient({ request } as never);
    const key = '1764550000000.6f1c2b3a-4d5e-4f60-8a9b-0c1d2e3f4a5b';
    await client.create('c1', {
      contactAt: '2026-12-01T02:00:00.000Z', content: 'Sample',
    }, key);
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      path: 'customers/c1/contact-records',
      method: 'POST',
      headers: { 'Idempotency-Key': key },
    }));
  });

  it('倒序列表显示记录，日期与时刻分开录，合成一个值提交到本客户的联系记录端点', async () => {
    await renderPanel();
    expect(await screen.findByText('Sample conversation', {}, WAIT)).toBeVisible();
    expect(screen.getByText('Sample Admin')).toBeVisible();

    // 日期走应用级 DatePicker，时刻是原生 time 输入；两者在组件边界合成 ISO 串。
    const date = await screen.findByLabelText('Contact time Date', {}, WAIT);
    expect(date).toBeVisible();
    expect(await screen.findByLabelText('Contact time Time', {}, WAIT)).toBeVisible();
    await userEvent.clear(date);
    await userEvent.type(date, '2026-12-01');
    await userEvent.clear(screen.getByLabelText('Contact time Time'));
    await userEvent.type(screen.getByLabelText('Contact time Time'), '09:30');

    const content = await screen.findByLabelText('Content', {}, WAIT);
    await userEvent.type(content, 'Follow-up call');
    await userEvent.click(screen.getByRole('button', { name: 'Add contact record' }));

    await waitFor(() => {
      const posts = api.mock.calls
        .map(([call]) => call)
        .filter((call) => call.method === 'POST');
      expect(posts).toHaveLength(1);
      expect(posts[0]?.path).toBe('customers/c1/contact-records');
      expect(posts[0]?.json).toMatchObject({ content: 'Follow-up call' });
      // 测试机本地时区换成 ISO，与服务端约定一致。
      expect((posts[0]?.json as { contactAt?: string })?.contactAt)
        .toBe(new Date('2026-12-01T09:30:00').toISOString());
    }, WAIT);
  });

  it('内容为空时不发请求，并提示必填', async () => {
    await renderPanel();
    await screen.findByText('Sample conversation', {}, WAIT);
    await userEvent.click(screen.getByRole('button', { name: 'Add contact record' }));
    expect(await screen.findByRole('alert', {}, WAIT)).toHaveTextContent(/required/i);
    expect(
      api.mock.calls.map(([call]) => call).filter((call) => call.method === 'POST'),
    ).toHaveLength(0);
  });
});
