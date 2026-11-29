import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import RequirementsBoardPage from '../../client/extensions/dev-requirements-board/index.js';
import type { TendencySnapshot } from '../../client/extensions/dev-requirements-board/model.js';
import FeedbackPage from '../../client/extensions/dev-feedback/index.js';
import type { FeedbackSnapshot } from '../../client/extensions/dev-feedback/model.js';
import {
  FOLLOW_UPS_FIXTURE,
  POOL_FIXTURE,
} from '../fixtures/requirements-board.js';
import { buildRequirementsBoard } from '../../server/dev-tools/requirements-board.js';
import { renderAuthenticatedClient } from '../helpers/authenticated-client.js';

/**
 * 验收第 4、6 条的渲染部分：看板「倾向」页签十行、证据链接、按下纠正后刷新；
 * 功能登记页签复用「未反馈」分组并多一列可排序的功能分。界面实测由主会话派界面检查员。
 */

const tendencies: TendencySnapshot = {
  generatedAt: '2026-11-28T08:00:00+08:00',
  dimensions: [
    {
      id: 'naming',
      label: '命名',
      samples: 5,
      accepted: 3,
      overturned: 1,
      supplemented: 1,
      defect: 0,
      silent: 0,
      conclusion: '多数接受默认（3/5）',
      evidence: ['FB-001', 'F-102', 'R033-02'],
    },
    ...[
      'scope',
      'order',
      'input',
      'density',
      'plan-first',
      'approval',
      'retention',
      'default-owner',
      'permission',
    ].map((id) => ({
      id,
      label: id,
      samples: 0,
      accepted: 0,
      overturned: 0,
      supplemented: 0,
      defect: 0,
      silent: 0,
      conclusion: '样本不足',
      evidence: [],
    })),
  ],
  signals: { total: 15, unmapped: 6, items: [] },
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ data }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const board = buildRequirementsBoard(POOL_FIXTURE, FOLLOW_UPS_FIXTURE);

async function renderBoard() {
  const corrections: { dimension: string; note: unknown }[] = [];
  let getCount = 0;
  const renderer = await renderAuthenticatedClient(<RequirementsBoardPage />, {
    route: '/dev/requirements-board',
    afterResponse: async (request, response) => {
      const pathname = new URL(request.url).pathname;
      if (request.method === 'GET' && pathname.endsWith('/dev/requirements-board')) {
        return json(board);
      }
      if (request.method === 'GET' && pathname.endsWith('/dev/tendencies')) {
        getCount += 1;
        return json(tendencies);
      }
      const correction = /\/dev\/tendencies\/([^/]+)\/corrections$/u.exec(
        pathname,
      );
      if (request.method === 'POST' && correction) {
        const body = (await request.clone().json()) as { note?: unknown };
        corrections.push({ dimension: correction[1] ?? '', note: body.note });
        return json(
          { dimension: correction[1], at: '2026-11-28T09:00:00+08:00' },
          201,
        );
      }
      return response;
    },
  });
  return { ...renderer, corrections, getCount: () => getCount };
}

describe('看板「倾向」页签', () => {
  it('十个维度各一行，结论后有证据链接', async () => {
    await renderBoard();
    const user = userEvent.setup();
    await user.click(
      await screen.findByTestId('tab-tendencies', {}, { timeout: 15_000 }),
    );
    const table = await screen.findByTestId(
      'tendencies-table',
      {},
      { timeout: 15_000 },
    );
    expect(within(table).getAllByRole('row')).toHaveLength(11);
    const naming = within(table).getByTestId('tendency-row-naming');
    expect(within(naming).getByText('多数接受默认（3/5）')).toBeInTheDocument();
    expect(
      within(naming).getByRole('link', { name: 'FB-001' }),
    ).toHaveAttribute('href', '/dev/feedback#FB-001');
    expect(within(naming).getByRole('link', { name: 'F-102' })).toHaveAttribute(
      'href',
      '/dev/tendencies#F-102',
    );
    expect(
      within(naming).getByRole('link', { name: 'R033-02' }),
    ).toHaveAttribute('href', '/dev/confirmations#R033-02');
  });

  it('「这条不对」追加纠正信号并重新取画像', async () => {
    const rendered = await renderBoard();
    const user = userEvent.setup();
    await user.click(
      await screen.findByTestId('tab-tendencies', {}, { timeout: 15_000 }),
    );
    await screen.findByTestId('tendencies-table', {}, { timeout: 15_000 });
    const before = rendered.getCount();
    await user.click(screen.getByTestId('correct-naming'));
    await waitFor(() => expect(rendered.getCount()).toBeGreaterThan(before), {
      timeout: 15_000,
    });
    expect(rendered.corrections).toEqual([
      { dimension: 'naming', note: undefined },
    ]);
  });
});

const scoreRegistry = [
  {
    id: 'a',
    module: '同一模块',
    page: 'a',
    feature: 'A',
    source: 'a.tsx',
    status: 'unfeedbacked',
    betaAt: '',
  },
  {
    id: 'b',
    module: '同一模块',
    page: 'b',
    feature: 'B',
    source: 'b.tsx',
    status: 'unfeedbacked',
    betaAt: '',
  },
  {
    id: 'c',
    module: '同一模块',
    page: 'c',
    feature: 'C',
    source: 'c.tsx',
    status: 'unfeedbacked',
    betaAt: '',
  },
];
const scoreSnapshot: FeedbackSnapshot = {
  generatedAt: '2026-11-28T08:00:00+08:00',
  items: [],
  registry: scoreRegistry,
  seen: {},
  counts: { new: 0, accepted: 0, fixed: 0, wontfix: 0, duplicate: 0 },
  scores: { a: 100, b: 70, c: 85 },
};

describe('功能登记页签的功能分', () => {
  it('未反馈单独成组，功能分可按分数排序', async () => {
    await renderAuthenticatedClient(<FeedbackPage />, {
      route: '/dev/feedback',
      afterResponse: (request, response) =>
        request.method === 'GET' &&
        new URL(request.url).pathname.endsWith('/dev/feedback')
          ? json(scoreSnapshot)
          : response,
    });
    await userEvent.setup().click(
      await screen.findByTestId('tab-registry', {}, { timeout: 15_000 }),
    );
    await screen.findByTestId(
      'registry-group-unfeedbacked',
      {},
      { timeout: 15_000 },
    );
    const table = screen.getByTestId('registry-table-同一模块');
    expect(within(table).getByTestId('registry-score-b')).toHaveTextContent(
      '70',
    );
    const order = () =>
      [...table.querySelectorAll('tbody tr')].map(
        (row) => (row as HTMLElement).dataset.testid ?? '',
      );
    expect(order()).toEqual([
      'registry-row-a',
      'registry-row-b',
      'registry-row-c',
    ]);
    const user = userEvent.setup();
    await user.click(screen.getByTestId('sort-by-score'));
    expect(order()).toEqual([
      'registry-row-a',
      'registry-row-c',
      'registry-row-b',
    ]);
  });
});
