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
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import SalesFlowStageEditPage from '../../client/pages/settings/sales-flow-stages/edit.js';
import SalesFlowStagesPage from '../../client/pages/settings/sales-flow-stages/index.js';
import SalesFlowStageNewPage from '../../client/pages/settings/sales-flow-stages/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-SAL-036 销售流程设置页：真实 hook 与路由容器，只把 HTTP 换成夹具。
 * 服务端已有的三个端点（列表 / 建 / 改）逐字照 schema 回答；示例阶段一律编造。
 */
const T = 15_000;
const WAIT = { timeout: T };
const manager: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const viewer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'salesFlowStages' },
      actions: ['view'],
    },
  ],
};

interface Stage {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly sort: number;
  readonly status: 'active' | 'inactive';
  readonly updatedAt: string;
}

const stage = (n: number, override: Partial<Stage> = {}): Stage => ({
  id: `s-${n}`,
  code: `STAGE-${n}`,
  name: `Stage ${n}`,
  sort: n,
  status: 'active',
  updatedAt: '2026-01-02T00:00:00.000Z',
  ...override,
});

let permissions: AuthorizationSnapshot;
let stages: Stage[];
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));
const notFound = () => new Response(null, { status: 404 });
const calls = (method: string) =>
  api.mock.calls.map(([call]) => call).filter((call) => call.method === method);
const listCalls = () =>
  calls('GET').filter((call) => call.path === 'sales-flow-stages');

/** GET 按 query.status 过滤，与服务端 FlowStageListQuery 的 active/inactive 一致。 */
function stagesFixture(items: readonly Stage[]): void {
  stages = [...items];
  answer = (call) => {
    if (call.method === 'GET' && call.path === 'sales-flow-stages') {
      const activeOnly = call.query?.status === 'active';
      return {
        items: stages
          .filter((row) => !activeOnly || row.status === 'active')
          .map((row) => ({ ...row })),
      };
    }
    if (call.method === 'POST' && call.path === 'sales-flow-stages') {
      const json = call.json as { code: string; name: string; sort?: number };
      const created = stage(stages.length + 1, {
        code: json.code,
        name: json.name,
        sort: json.sort ?? stages.length + 1,
      });
      stages.push(created);
      return created;
    }
    if (
      call.method === 'PATCH' &&
      call.path?.startsWith('sales-flow-stages/')
    ) {
      const id = call.path.slice('sales-flow-stages/'.length);
      const found = stages.find((row) => row.id === id);
      if (found === undefined) return notFound();
      Object.assign(found, call.json ?? {});
      return { ...found };
    }
    return notFound();
  };
}

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route
          path='/settings/sales-flow-stages'
          element={<SalesFlowStagesPage />}
        >
          <Route path='new' element={<SalesFlowStageNewPage />} />
          <Route path=':stageId/edit' element={<SalesFlowStageEditPage />} />
        </Route>
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: { ...enUS } },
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

afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = notFound;
});

describe('RS-SAL-036 销售流程设置页', () => {
  it('列出阶段名、排序码与状态，且只读的人看不到新建', async () => {
    stagesFixture([stage(1), stage(2), stage(3)]);
    await renderAt('/settings/sales-flow-stages', viewer);

    expect(await screen.findByText('Stage 1', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('Stage 2', {}, WAIT)).toBeVisible();
    expect(await screen.findByText('Stage 3', {}, WAIT)).toBeVisible();
    const table = await screen.findByRole('table', {}, WAIT);
    for (const header of ['Code', 'Stage name', 'Sort', 'Status']) {
      expect(
        within(table).getByRole('columnheader', { name: header }),
      ).toBeVisible();
    }
    expect(within(table).getAllByText('Active')).toHaveLength(3);
    expect(listCalls().at(-1)?.path).toBe('sales-flow-stages');
    expect(
      screen.queryByRole('button', { name: 'New stage' }),
    ).not.toBeInTheDocument();
  });

  it('新建阶段把 code/name/sort 送到已有的 POST 端点', async () => {
    stagesFixture([stage(1)]);
    await renderAt('/settings/sales-flow-stages/new', manager);

    const code = await screen.findByRole('textbox', { name: 'Code' }, WAIT);
    await userEvent.type(code, 'STAGE-02');
    const name = await screen.findByRole(
      'textbox',
      { name: 'Stage name' },
      WAIT,
    );
    await userEvent.type(name, 'Stage Two');
    const sort = await screen.findByRole('spinbutton', { name: 'Sort' }, WAIT);
    await userEvent.clear(sort);
    await userEvent.type(sort, '2');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Create' }, WAIT),
    );

    await waitFor(() => {
      const post = calls('POST').find(
        (call) => call.path === 'sales-flow-stages',
      );
      expect(post?.json).toEqual({
        code: 'STAGE-02',
        name: 'Stage Two',
        sort: 2,
      });
    }, WAIT);
  });

  it('到 15 个阶段时禁用新建并写明上限', async () => {
    stagesFixture(Array.from({ length: 15 }, (_, index) => stage(index + 1)));
    await renderAt('/settings/sales-flow-stages', manager);

    expect(await screen.findByText('Stage 15', {}, WAIT)).toBeVisible();
    expect(
      await screen.findByRole('button', { name: 'New stage' }, WAIT),
    ).toBeDisabled();
    expect(
      await screen.findByText(/at most 15 stages/u, {}, WAIT),
    ).toBeVisible();
  });

  it('停用阶段走 PATCH，且只看启用时它不再出现在列表里', async () => {
    stagesFixture([stage(1), stage(2), stage(3)]);
    await renderAt('/settings/sales-flow-stages', manager);
    await screen.findByText('Stage 2', {}, WAIT);

    await userEvent.click(
      await screen.findByRole(
        'button',
        { name: 'Actions for Stage 2' },
        WAIT,
      ),
    );
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Deactivate' }, WAIT),
    );
    await waitFor(() => {
      const patch = calls('PATCH').find(
        (call) => call.path === 'sales-flow-stages/s-2',
      );
      expect(patch?.json).toEqual({ status: 'inactive' });
    }, WAIT);
    await waitFor(() => {
      const row = screen.getByText('Stage 2').closest('tr');
      expect(within(row as HTMLElement).getByText('Inactive')).toBeVisible();
    }, WAIT);
    expect(
      calls('DELETE').some((call) => call.path.startsWith('sales-flow-stages')),
    ).toBe(false);

    const activeOnly = await screen.findByRole(
      'checkbox',
      { name: 'Active only' },
      WAIT,
    );
    await userEvent.click(activeOnly);
    await waitFor(() => {
      expect(screen.queryByText('Stage 2')).not.toBeInTheDocument();
    }, WAIT);
    expect(screen.getByText('Stage 1')).toBeInTheDocument();
    expect(listCalls().at(-1)?.query?.status).toBe('active');
  });

  it('编辑阶段只 PATCH 改过的名字', async () => {
    stagesFixture([stage(1), stage(2)]);
    await renderAt('/settings/sales-flow-stages/s-2/edit', manager);

    const name = await screen.findByRole(
      'textbox',
      { name: 'Stage name' },
      WAIT,
    );
    expect(name).toHaveValue('Stage 2');
    await userEvent.clear(name);
    await userEvent.type(name, 'Stage Two');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Save' }, WAIT),
    );

    await waitFor(() => {
      const patch = calls('PATCH').find(
        (call) => call.path === 'sales-flow-stages/s-2',
      );
      expect(patch?.json).toEqual({ name: 'Stage Two' });
    }, WAIT);
  });

  it('上移交换相邻阶段的 sort 值', async () => {
    stagesFixture([stage(1), stage(2)]);
    await renderAt('/settings/sales-flow-stages', manager);
    await screen.findByText('Stage 2', {}, WAIT);

    await userEvent.click(
      await screen.findByRole(
        'button',
        { name: 'Actions for Stage 2' },
        WAIT,
      ),
    );
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Move up' }, WAIT),
    );

    await waitFor(() => {
      const patches = calls('PATCH').filter((call) =>
        call.path.startsWith('sales-flow-stages/'),
      );
      expect(
        patches.map((call) => [call.path, call.json]),
      ).toEqual([
        ['sales-flow-stages/s-1', { sort: 2 }],
        ['sales-flow-stages/s-2', { sort: 1 }],
      ]);
    }, WAIT);
  });
});
