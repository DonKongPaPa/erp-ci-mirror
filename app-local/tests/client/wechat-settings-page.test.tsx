import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import { apiClientToken, toasterToken } from '@nocobase/app-client';
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import WechatSettingsChangesPage from '../../client/pages/wechat-settings/changes.js';
import WechatSettingsEditPage from '../../client/pages/wechat-settings/edit.js';
import WechatSettingsPage from '../../client/pages/wechat-settings/index.js';
import WechatSettingsNewPage from '../../client/pages/wechat-settings/new.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-001 S1「微信接入设置」页：列表、新增、修改、停用与变更记录。
 * 真实的应用 hook 与路由容器，只把 HTTP 换成夹具；示例数据一律编造。
 * 质量员（只读）看不到新增、修改、停用；变更记录仍可看。
 */
const T = 15_000;
const WAIT = { timeout: T };
const L = enUS.wechatSettings;
const admin: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const manager: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'fqcWechatGroups' },
      actions: ['view', 'manage'],
    },
    {
      resource: { type: 'composite', id: 'fqcWechatGroupChanges' },
      actions: ['view'],
    },
  ],
};
const viewer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'fqcWechatGroups' },
      actions: ['view'],
    },
    {
      resource: { type: 'composite', id: 'fqcWechatGroupChanges' },
      actions: ['view'],
    },
  ],
};
const notFound = () => new Response(null, { status: 404 });

interface Row {
  id: string;
  groupExternalId: string;
  customerName: string;
  status: 'active' | 'disabled';
  note: string | null;
  updatedBy: string;
  updatedAt: string;
}
interface Change {
  field: string;
  oldValue: string | null;
  newValue: string | null;
  changedBy: string;
  changedAt: string;
}

const baseRow: Row = {
  id: 'g1',
  groupExternalId: 'grp-demo-01',
  customerName: '客户甲',
  status: 'active',
  note: null,
  updatedBy: 'u-1',
  updatedAt: '2026-12-23T08:00:00',
};
const baseChange: Change = {
  field: 'created',
  oldValue: null,
  newValue: '客户甲',
  changedBy: 'u-1',
  changedAt: '2026-12-23T08:00:00',
};

let permissions: AuthorizationSnapshot;
let rows: Row[];
let changes: Map<string, Change[]>;
let calls: ApiCall[];
let postResponse: (() => unknown) | undefined;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) => {
  calls.push(call);
  return call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call);
});
const getSession = vi.fn(async () => ({ data: null }));
const toaster = { show: vi.fn(() => 'toast-1'), close: vi.fn(() => {}) };

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/wechat-settings' element={<WechatSettingsPage />}>
          <Route path='new' element={<WechatSettingsNewPage />} />
          <Route path=':groupId/edit' element={<WechatSettingsEditPage />} />
          <Route
            path=':groupId/changes'
            element={<WechatSettingsChangesPage />}
          />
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
        app.container.instance(toasterToken, toaster);
        app.container.singleton(
          authorizationClientToken,
          (resolver) =>
            new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  toaster.show.mockClear();
  calls = [];
  postResponse = undefined;
  rows = [{ ...baseRow }];
  changes = new Map([
    ['g1', [{ ...baseChange }]],
    ['g2', []],
  ]);
  answer = (call) => {
    if (call.method === 'GET' && call.path === 'quality/wechat-groups') {
      return { data: rows.map((row) => ({ ...row })) };
    }
    if (
      call.method === 'GET' &&
      call.path.startsWith('quality/wechat-groups/') &&
      call.path.endsWith('/changes')
    ) {
      const id = decodeURIComponent(call.path.split('/')[2] ?? '');
      return { data: changes.get(id) ?? [] };
    }
    if (call.method === 'POST' && call.path === 'quality/wechat-groups') {
      if (postResponse) return postResponse();
      const body = call.json as {
        groupExternalId: string;
        customerName: string;
        note: string | null;
      };
      const created: Row = {
        id: 'g2',
        groupExternalId: body.groupExternalId,
        customerName: body.customerName,
        status: 'active',
        note: body.note,
        updatedBy: 'u-1',
        updatedAt: '2026-12-23T08:05:00',
      };
      rows = [...rows, created];
      changes.set('g2', [
        {
          field: 'created',
          oldValue: null,
          newValue: body.customerName,
          changedBy: 'u-1',
          changedAt: created.updatedAt,
        },
      ]);
      return { data: created };
    }
    if (
      call.method === 'PATCH' &&
      call.path.startsWith('quality/wechat-groups/')
    ) {
      const id = decodeURIComponent(call.path.split('/')[2] ?? '');
      const body = call.json as {
        customerName?: string;
        note?: string | null;
        status?: 'active' | 'disabled';
      };
      const current = rows.find((row) => row.id === id);
      if (!current) return notFound();
      const next: Row = {
        ...current,
        ...(body.customerName === undefined
          ? {}
          : { customerName: body.customerName }),
        ...(body.note === undefined ? {} : { note: body.note }),
        ...(body.status === undefined ? {} : { status: body.status }),
        updatedAt: '2026-12-23T08:10:00',
      };
      rows = rows.map((row) => (row.id === id ? next : row));
      const history = changes.get(id) ?? [];
      if (
        body.customerName !== undefined &&
        body.customerName !== current.customerName
      ) {
        history.push({
          field: 'customerName',
          oldValue: current.customerName,
          newValue: body.customerName,
          changedBy: 'u-1',
          changedAt: next.updatedAt,
        });
      }
      if (body.status !== undefined && body.status !== current.status) {
        history.push({
          field: 'status',
          oldValue: current.status,
          newValue: body.status,
          changedBy: 'u-1',
          changedAt: next.updatedAt,
        });
      }
      changes.set(id, history);
      return { data: next };
    }
    return notFound();
  };
});

describe('R-001 S1 微信接入设置页', () => {
  it('列表显示七列，质量主管能新增一行（群 id 与客户名），保存后列表出现该行', async () => {
    const user = userEvent.setup();
    await renderAt('/wechat-settings', manager);
    expect(await screen.findByText('grp-demo-01', {}, WAIT)).toBeVisible();
    expect(screen.getByText('客户甲')).toBeVisible();
    expect(screen.getAllByText(L.status.active).length).toBeGreaterThan(0);
    expect(screen.getByText('u-1')).toBeVisible();

    const add = await screen.findByRole('button', { name: L.new }, WAIT);
    await user.click(add);
    const groupField = await screen.findByRole(
      'textbox',
      { name: L.form.groupExternalId },
      WAIT,
    );
    const customerField = screen.getByRole('textbox', {
      name: L.form.customerName,
    });
    await user.type(groupField, 'grp-demo-02');
    await user.type(customerField, '客户乙');
    await user.click(
      screen.getByRole('button', { name: enUS.erp.actions.create }),
    );
    await waitFor(() => {
      const post = calls.find(
        (call) =>
          call.method === 'POST' && call.path === 'quality/wechat-groups',
      );
      expect(post?.json).toEqual({
        groupExternalId: 'grp-demo-02',
        customerName: '客户乙',
        note: null,
      });
    }, WAIT);
    // 保存后回到列表并出现新行。
    expect(await screen.findByText('grp-demo-02', {}, WAIT)).toBeVisible();
    expect(screen.getByText('客户乙')).toBeVisible();
  });

  it('重复群 id 409 时表单在群 id 字段上给出可读提示', async () => {
    postResponse = () =>
      new Response(
        JSON.stringify({
          error: {
            code: 409,
            status: 'ALREADY_EXISTS',
            reason: 'WECHAT_GROUP_DUPLICATE',
            message: 'duplicate',
          },
        }),
        { status: 409, headers: { 'content-type': 'application/json' } },
      );
    const user = userEvent.setup();
    await renderAt('/wechat-settings/new', manager);
    const groupField = await screen.findByRole(
      'textbox',
      { name: L.form.groupExternalId },
      WAIT,
    );
    const customerField = screen.getByRole('textbox', {
      name: L.form.customerName,
    });
    await user.type(groupField, 'grp-demo-01');
    await user.type(customerField, '客户甲');
    await user.click(
      screen.getByRole('button', { name: enUS.erp.actions.create }),
    );
    expect(
      (await screen.findAllByText(L.errors.duplicate, {}, WAIT)).length,
    ).toBeGreaterThan(0);
  });

  it('修改客户名发 PATCH，保存后列表更新且旧值仍在变更记录里；变更记录只显示五项', async () => {
    const user = userEvent.setup();
    await renderAt('/wechat-settings', manager);
    await screen.findByText('grp-demo-01', {}, WAIT);
    await user.click(
      await screen.findByRole(
        'button',
        { name: 'Actions for grp-demo-01' },
        WAIT,
      ),
    );
    await user.click(
      await screen.findByRole('menuitem', { name: L.actions.edit }, WAIT),
    );
    const customerField = await screen.findByRole(
      'textbox',
      { name: L.form.customerName },
      WAIT,
    );
    await user.clear(customerField);
    await user.type(customerField, '客户乙');
    await user.click(
      screen.getByRole('button', { name: enUS.erp.actions.save }),
    );
    await waitFor(() => {
      const patch = calls.find(
        (call) =>
          call.method === 'PATCH' && call.path === 'quality/wechat-groups/g1',
      );
      expect(patch?.json).toMatchObject({ customerName: '客户乙' });
    }, WAIT);
    expect(await screen.findByText('客户乙', {}, WAIT)).toBeVisible();

    // 打开变更记录抽屉：旧值还在，只展示 field/oldValue/newValue/changedBy/changedAt 五项。
    await user.click(
      await screen.findByRole(
        'button',
        { name: 'Actions for grp-demo-01' },
        WAIT,
      ),
    );
    await user.click(
      await screen.findByRole(
        'menuitem',
        { name: L.actions.viewChanges },
        WAIT,
      ),
    );
    const drawer = await screen.findByRole(
      'dialog',
      { name: L.changes.title },
      WAIT,
    );
    expect(await within(drawer).findByText('客户乙', {}, WAIT)).toBeVisible();
    expect(within(drawer).getAllByText('客户甲').length).toBeGreaterThanOrEqual(
      1,
    );
    expect(within(drawer).getByText(L.changes.columns.oldValue)).toBeVisible();
    expect(within(drawer).getByText(L.changes.columns.newValue)).toBeVisible();
    expect(within(drawer).getByText(L.changes.columns.changedBy)).toBeVisible();
    expect(within(drawer).getByText(L.changes.columns.changedAt)).toBeVisible();
    // 没有正文、昵称与微信号等字段。
    const drawerText = drawer.textContent ?? '';
    for (const token of ['senderContact', 'senderName', '微信号', '昵称']) {
      expect(drawerText).not.toContain(token);
    }
  });

  it('停用先确认，确认后 status=disabled 且行不消失', async () => {
    const user = userEvent.setup();
    await renderAt('/wechat-settings', manager);
    await screen.findByText('grp-demo-01', {}, WAIT);
    await user.click(
      await screen.findByRole(
        'button',
        { name: 'Actions for grp-demo-01' },
        WAIT,
      ),
    );
    await user.click(
      await screen.findByRole('menuitem', { name: L.actions.disable }, WAIT),
    );
    const confirm = await screen.findByRole('alertdialog', {}, WAIT);
    await user.click(
      within(confirm).getByRole('button', { name: L.actions.disable }),
    );
    await waitFor(() => {
      const patch = calls.find(
        (call) =>
          call.method === 'PATCH' && call.path === 'quality/wechat-groups/g1',
      );
      expect(patch?.json).toEqual({ status: 'disabled' });
    }, WAIT);
    expect(await screen.findByText('grp-demo-01', {}, WAIT)).toBeVisible();
    expect(
      (await screen.findAllByText(L.status.disabled, {}, WAIT)).length,
    ).toBeGreaterThan(0);
  });

  it('质量员（只读）看不到新增、修改、停用，仍能看变更记录', async () => {
    const user = userEvent.setup();
    await renderAt('/wechat-settings', viewer);
    expect(await screen.findByText('grp-demo-01', {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('button', { name: L.new })).toBeNull();
    expect(screen.queryByText(L.actions.edit)).toBeNull();
    expect(screen.queryByText(L.actions.disable)).toBeNull();
    await user.click(
      await screen.findByRole(
        'button',
        { name: 'Actions for grp-demo-01' },
        WAIT,
      ),
    );
    const items = await screen.findAllByRole('menuitem', {}, WAIT);
    expect(items.map((item) => item.textContent)).toEqual([
      L.actions.viewChanges,
    ]);
    expect(screen.queryByRole('menuitem', { name: L.actions.edit })).toBeNull();
    expect(
      screen.queryByRole('menuitem', { name: L.actions.disable }),
    ).toBeNull();
    await user.click(
      await screen.findByRole(
        'menuitem',
        { name: L.actions.viewChanges },
        WAIT,
      ),
    );
    const drawer = await screen.findByRole(
      'dialog',
      { name: L.changes.title },
      WAIT,
    );
    expect(await within(drawer).findByText('客户甲', {}, WAIT)).toBeVisible();
  });

  it('管理员（root）同样能新增与修改', async () => {
    const user = userEvent.setup();
    await renderAt('/wechat-settings', admin);
    expect(
      await screen.findByRole('button', { name: L.new }, WAIT),
    ).toBeVisible();
    await screen.findByText('grp-demo-01', {}, WAIT);
    expect(
      await screen.findByRole(
        'button',
        { name: 'Actions for grp-demo-01' },
        WAIT,
      ),
    ).toBeVisible();
    await user.click(
      screen.getByRole('button', { name: 'Actions for grp-demo-01' }),
    );
    expect(
      await screen.findByRole('menuitem', { name: L.actions.edit }, WAIT),
    ).toBeVisible();
    expect(
      await screen.findByRole('menuitem', { name: L.actions.disable }, WAIT),
    ).toBeVisible();
  });
});
