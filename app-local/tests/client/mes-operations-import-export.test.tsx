import { apiClientToken } from '@nocobase/app-client';
import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import MesOperationsPage from '../../client/pages/mes/operations/index.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-MFG-004 整改：工序列表的导出与导入按钮。导出只读随 view 显示，
 * 导入只给 maintain；导入对话框下载模板、上传 CSV、展示行级问题。
 */
const T = 15_000;
const WAIT = { timeout: T };
const L = enUS.mesSettings;
const AT = '2026-12-01T08:00:00.000Z';

const maintain: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'mesSettings' },
      actions: ['view', 'maintain'],
    },
  ],
};
const viewOnly: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'mesSettings' }, actions: ['view'] },
  ],
};

const PAGE = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});
const notFound = () => new Response(null, { status: 404 });

const ROW = {
  id: 'op1',
  code: 'OP-01',
  name: 'Alpha',
  defaultWorkCenterId: 'wc1',
  sortOrder: 1,
  unitHourlyCapacity: null,
  equipmentRequired: null,
  handoverConfirm: null,
  inspectionFree: null,
  autoComplete: null,
  currentReportLimit: null,
  previousReportLimit: null,
  displayStatus: 'active',
  active: true,
  createdBy: { userId: 'u1', name: 'Sample creator' },
  createdAt: AT,
  updatedAt: AT,
};

let answer: (call: ApiCall) => unknown = notFound;
let permissions: AuthorizationSnapshot = maintain;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions' ? { data: permissions } : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

const calls = (): ApiCall[] => api.mock.calls.map(([call]) => call);
const callsOf = (method: string, path: string): ApiCall[] =>
  calls().filter((call) => call.method === method && call.path === path);
const exportCalls = (): ApiCall[] =>
  calls().filter(
    (call) =>
      call.method === 'GET' &&
      call.path === 'operations/export' &&
      (call.query as Record<string, unknown> | undefined)?.active === 'all',
  );

async function renderPage(grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/mes/operations' element={<MesOperationsPage />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route: '/mes/operations',
      locale: 'en-US',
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
  answer = (call) => {
    if (call.path === 'operations') return PAGE(ROW);
    if (call.path.startsWith('work-centers')) {
      return PAGE({ id: 'wc1', code: 'WC-01', name: 'Center one', active: true });
    }
    return notFound();
  };
  permissions = maintain;
});
afterEach(() => vi.unstubAllGlobals());

describe('RS-MFG-004 工序导出', () => {
  it('按当前筛选请求导出端点并下载 CSV', async () => {
    const createObjectURL = vi.fn(() => 'blob:operations');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: createObjectURL,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: revokeObjectURL,
    });
    answer = (call) => {
      if (call.path === 'operations/export') {
        return new Response('\uFEFF工序编号,工序名称\r\n', {
          headers: { 'content-type': 'text/csv; charset=utf-8' },
        });
      }
      if (call.path === 'operations') return PAGE(ROW);
      if (call.path.startsWith('work-centers')) {
        return PAGE({ id: 'wc1', code: 'WC-01', name: 'Center one', active: true });
      }
      return notFound();
    };
    await renderPage(viewOnly);
    const button = await screen.findByRole('button', { name: L.exportAction }, WAIT);
    await waitFor(() => expect(button).toBeEnabled(), WAIT);
    await userEvent.click(button);
    await waitFor(() => expect(exportCalls().length).toBe(1), WAIT);
    // 响应落进下载通道：createObjectURL 被调用说明 CSV 走到了 downloadCsv。
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1), WAIT);
  });
});

describe('RS-MFG-004 工序导入', () => {
  it('maintain 可见导入；上传 CSV 后按文件内容调用导入端点并显示计数', async () => {
    const file = new File(
      ['工序编号,工序名称\nOP-09,编造工序\n'],
      'operations.csv',
      { type: 'text/csv' },
    );
    answer = (call) => {
      if (call.path === 'operations/import') {
        return {
          created: 1,
          updated: 0,
          issues: [{ row: 3, code: 'MES_IMPORT_REQUIRED', field: 'name', message: '必填列为空' }],
        };
      }
      if (call.path === 'operations') return PAGE(ROW);
      if (call.path.startsWith('work-centers')) {
        return PAGE({ id: 'wc1', code: 'WC-01', name: 'Center one', active: true });
      }
      return notFound();
    };
    await renderPage(maintain);
    const importButton = await screen.findByRole('button', { name: L.import.action }, WAIT);
    await userEvent.click(importButton);
    const dialog = await screen.findByRole('dialog', {}, WAIT);
    expect(await screen.findByRole('link', { name: L.import.downloadTemplate }, WAIT))
      .toHaveAttribute('href', expect.stringContaining('import-samples/operations.csv'));
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    await userEvent.upload(input, file);
    const submit = await screen.findByRole('button', { name: L.import.submit }, WAIT);
    await waitFor(() => expect(submit).toBeEnabled(), WAIT);
    await userEvent.click(submit);
    await waitFor(() => expect(callsOf('POST', 'operations/import').length).toBe(1), WAIT);
    expect(callsOf('POST', 'operations/import')[0]?.json).toMatchObject({
      csv: '工序编号,工序名称\nOP-09,编造工序\n',
    });
    expect(await screen.findByText(/Created 1, updated 0, row-level issues 1/u, {}, WAIT))
      .toBeInTheDocument();
    expect(await screen.findByText('必填列为空', {}, WAIT)).toBeInTheDocument();
  });

  it('只有 view 的会话看不到导入按钮，导出仍在', async () => {
    await renderPage(viewOnly);
    expect(await screen.findByRole('button', { name: L.exportAction }, WAIT)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: L.import.action })).not.toBeInTheDocument();
  });
});
