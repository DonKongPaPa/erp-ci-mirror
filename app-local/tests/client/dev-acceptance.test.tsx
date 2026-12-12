import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import AcceptancePage from '../../client/extensions/dev-acceptance/index.js';
import type {
  AcceptanceChecklistRow,
  AcceptanceSnapshot,
} from '../../client/extensions/dev-acceptance/model.js';
import {
  appendVerdict,
  buildSnapshot,
  emptyAcceptanceState,
  type AcceptanceState,
} from '../../server/dev-tools/acceptance.js';
import { createAuthenticatedClientRenderer } from '../helpers/authenticated-client.js';

/**
 * 待验收事项页：连被拦截的 fetch，不碰真应用。两道夹具覆盖「一条几条验收标准、域默认链接」
 * 与「过 / 不过 + 备注、刷新后从服务端读回状态」。断言照验收标准：渲染、逐条标、刷新仍在。
 */
const NOW = '2026-12-03T00:00:00+08:00';

const CHECKLIST: readonly AcceptanceChecklistRow[] = [
  {
    id: 'RS-SAL-001',
    domain: 'SAL',
    name: '销售订单列表',
    lane: '无',
    status: '已实现',
    criteria: '①列表可见；②能打开',
    verdict: '验收通过',
    links: [{ title: '打开 /sales-orders', url: '/sales-orders' }],
  },
  {
    id: 'RS-CUS-002',
    domain: 'CUS',
    name: '客户列表筛选',
    lane: 'app-local/client/pages/customers/index.tsx',
    status: '部分',
    criteria: '①筛选可点',
    verdict: '待验收',
    links: [{ title: '打开 /customers', url: '/customers' }],
  },
];

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ data }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const renderClient = createAuthenticatedClientRenderer();

interface Posted {
  readonly id: string;
  readonly body: { verdict: string; note?: string };
}

async function renderAcceptance(initialState: AcceptanceState = emptyAcceptanceState()) {
  let state = initialState;
  let snapshot: AcceptanceSnapshot = buildSnapshot(CHECKLIST, state, NOW);
  const posted: Posted[] = [];
  const render = () =>
    renderClient(<AcceptancePage />, {
      locale: 'zh-CN',
      afterResponse: async (request, response) => {
        const pathname = new URL(request.url).pathname;
        if (request.method === 'GET' && pathname.endsWith('/dev/acceptance')) {
          return json(snapshot);
        }
        const match = /\/dev\/acceptance\/([^/]+)\/verdict$/u.exec(pathname);
        if (request.method === 'POST' && match) {
          const body = (await request.clone().json()) as Posted['body'];
          const id = match[1] ?? '';
          posted.push({ id, body });
          state = appendVerdict(state, id, body.verdict, body.note ?? '', NOW);
          snapshot = buildSnapshot(CHECKLIST, state, NOW);
          return json(snapshot, 201);
        }
        return response;
      },
    });
  const view = await render();
  return {
    view,
    posted,
    rerender: render,
    state: () => state,
  };
}

describe('待验收事项页：清单与逐条判断', () => {
  it('列出编号、名称、可点链接、验收标准原文、差距状态与清单结论', async () => {
    await renderAcceptance();
    await screen.findByRole('progressbar', { name: '已验收 0 / 共 2' }, { timeout: 15_000 });

    const card = await screen.findByTestId(
      'pending-RS-SAL-001',
      {},
      { timeout: 15_000 },
    );
    expect(within(card).getByText('销售订单列表')).toBeInTheDocument();
    expect(within(card).getByText('①列表可见；②能打开')).toBeInTheDocument();
    expect(within(card).getByText('当前差距状态：已实现')).toBeInTheDocument();
    expect(within(card).getByText('清单结论：验收通过')).toBeInTheDocument();
    const link = within(card).getByRole('link', {
      name: /打开 \/sales-orders/u,
    });
    expect(link).toHaveAttribute('href', expect.stringContaining('/sales-orders'));
    // 选项点一下就选中，键盘也能操作。
    expect(within(card).getByRole('radio', { name: '过' })).toBeInTheDocument();
    expect(within(card).getByRole('radio', { name: '不过' })).toBeInTheDocument();
  });

  it('标「过」后这道收成一行留在原位，重新打开页面状态还在', async () => {
    const { view, posted, rerender } = await renderAcceptance();
    const card = await screen.findByTestId(
      'pending-RS-SAL-001',
      {},
      { timeout: 15_000 },
    );
    await userEvent.click(within(card).getByRole('radio', { name: '过' }));
    await userEvent.click(
      within(card).getByRole('button', { name: /提交/u }),
    );

    const row = await screen.findByTestId(
      'answered-RS-SAL-001',
      {},
      { timeout: 15_000 },
    );
    expect(within(row).getByText('通过')).toBeInTheDocument();
    expect(posted).toEqual([
      { id: 'RS-SAL-001', body: { verdict: 'pass', note: '' } },
    ]);

    // 模拟刷新：上一个页面卸载，服务端状态由 POST 更新，新的页面重新 GET。
    // 刷新后「待验收」只列还没标的，标过的到「已验收」里回查（与待确认页同一口径）。
    view.unmount();
    await rerender();
    await screen.findByRole(
      'progressbar',
      { name: '已验收 1 / 共 2' },
      { timeout: 15_000 },
    );
    await userEvent.click(screen.getByTestId('count-answered'));
    const persisted = await screen.findByTestId(
      'answered-RS-SAL-001',
      {},
      { timeout: 15_000 },
    );
    expect(within(persisted).getByText('通过')).toBeInTheDocument();
    await screen.findByRole(
      'progressbar',
      { name: '已验收 1 / 共 2' },
      { timeout: 15_000 },
    );
  });

  it('键盘 2 选「不过」、Ctrl+Enter 提交，备注一并写到服务端', async () => {
    const { posted } = await renderAcceptance();
    const card = await screen.findByTestId(
      'pending-RS-CUS-002',
      {},
      { timeout: 15_000 },
    );
    fireEvent.keyDown(card, { key: '2' });
    await waitFor(
      () =>
        expect(within(card).getByRole('radio', { name: '不过' })).toHaveAttribute(
          'aria-checked',
          'true',
        ),
      { timeout: 15_000 },
    );
    await userEvent.type(
      within(card).getByRole('textbox', { name: '标注一句（可不填）' }),
      '缺导出',
    );
    fireEvent.keyDown(card, { key: 'Enter', ctrlKey: true });
    const row = await screen.findByTestId(
      'answered-RS-CUS-002',
      {},
      { timeout: 15_000 },
    );
    expect(within(row).getByText('不通过')).toBeInTheDocument();
    expect(posted).toEqual([
      { id: 'RS-CUS-002', body: { verdict: 'fail', note: '缺导出' } },
    ]);
  });

  it('按域筛选后只剩那个域的条目', async () => {
    await renderAcceptance();
    await screen.findByTestId('pending-RS-SAL-001', {}, { timeout: 15_000 });
    await userEvent.click(
      screen.getByRole('button', { name: /CUS\s*1/u }),
    );
    await screen.findByTestId('pending-RS-CUS-002', {}, { timeout: 15_000 });
    expect(screen.queryByTestId('pending-RS-SAL-001')).not.toBeInTheDocument();
  });

  it('272 条时首屏只挂一页，点「加载更多」才挂下一页', async () => {
    const many: AcceptanceChecklistRow[] = Array.from(
      { length: 272 },
      (_, index) => ({
        id: `RS-SAL-${String(index + 1).padStart(3, '0')}`,
        domain: 'SAL',
        name: `夹具第 ${index + 1} 条`,
        lane: '无',
        status: '已实现',
        criteria: '①能打开',
        verdict: '待验收',
        links: [{ title: '打开 /sales-orders', url: '/sales-orders' }],
      }),
    );
    const render = () =>
      renderClient(<AcceptancePage />, {
        locale: 'zh-CN',
        afterResponse: async (request, response) => {
          const pathname = new URL(request.url).pathname;
          if (request.method === 'GET' && pathname.endsWith('/dev/acceptance')) {
            return json(buildSnapshot(many, emptyAcceptanceState(), NOW));
          }
          return response;
        },
      });
    await render();
    await screen.findByTestId(
      'pending-RS-SAL-001',
      {},
      { timeout: 15_000 },
    );
    expect(screen.queryByTestId('pending-RS-SAL-013')).not.toBeInTheDocument();
    expect(await screen.findByText('已显示 12 / 272')).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', { name: /加载更多/u }),
    );
    await screen.findByTestId('pending-RS-SAL-013', {}, { timeout: 15_000 });
  });
});
