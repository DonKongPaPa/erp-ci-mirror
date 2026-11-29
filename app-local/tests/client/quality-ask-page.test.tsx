import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';

import AskPage from '../../client/pages/quality/ask.js';
import { renderAuthenticatedClient } from '../helpers/authenticated-client.js';

/**
 * R-004 页面验收：输入框提交问题、回答与聚合并排、范围说明可见、错误态可读。
 * 后端回答通过 afterResponse 用编造数据替换，不连模型；真实授权与请求仍由应用跑。
 * 页面上不出现邮箱、手机号、用户名、账号 id。
 */

const ASK_PAGE_GRANT = {
  resource: { type: 'page', id: 'qualityAsk' },
  actions: [{ action: 'access' }],
};
const FQC_VIEW = {
  resource: { type: 'composite', id: 'fqc' },
  actions: [{ action: 'view', policy: { type: 'composite', scopes: { fqcTickets: 'allRecords' } } }],
};

function answerResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

it('R-004 页面：提交问题后显示回答、聚合数字与本次查询范围', async () => {
  const answer = '按聚合数字成文：共三张未关工单，经办人 A1 两张、A2 一张。';
  await renderAuthenticatedClient(<AskPage />, {
    member: true,
    grants: [ASK_PAGE_GRANT, FQC_VIEW],
    config: { quality: { drafting: { modelEnabled: true } } },
    afterResponse: (request, response) => {
      if (!new URL(request.url).pathname.endsWith('/quality/ask')) return response;
      return answerResponse(200, {
        data: {
          answer,
          ticketStats: {
            range: { from: '2026-01-01', to: '2026-03-01' },
            total: 3,
            byState: { open: 3, in_progress: 0, resolved: 0, closed: 0, reopened: 0 },
            byDepartment: [{ departmentTitle: '质量部', count: 3 }],
            byAssignee: [{ key: 'A1', count: 2 }, { key: 'A2', count: 1 }],
            unassigned: 0,
          },
          assignees: [{ key: 'A1', name: '编造的甲' }, { key: 'A2', name: '编造的乙' }],
        },
      });
    },
  });

  const input = await screen.findByRole('textbox', {}, { timeout: 15_000 });
  await userEvent.type(input, '现在有多少张未关的工单');
  const submit = await screen.findByRole('button', { name: /^Ask$/u }, { timeout: 15_000 });
  await waitFor(() => expect(submit).toBeEnabled(), { timeout: 15_000 });
  await userEvent.click(submit);

  expect(await screen.findByText(answer, {}, { timeout: 15_000 })).toBeVisible();
  // 范围说明与聚合数字都在页面上，用户能拿回答对数。
  expect(screen.getByText(/2026-01-01/u)).toBeVisible();
  expect(screen.getByText(/2026-03-01/u)).toBeVisible();
  expect(screen.getByText('Total: 3')).toBeVisible();
  expect(screen.getByText(/Scope of this answer/u)).toBeVisible();
  // 页面本体不出现任何联系方式与账号标识。
  const rendered = document.body.textContent ?? '';
  for (const marker of ['@example.test', 'senderContact', 'assigneeId', 'username']) {
    expect(rendered.includes(marker), `页面不该出现 ${marker}`).toBe(false);
  }
}, 60_000);

it('R-004 页面：403 时给出可读错误，不显示回答', async () => {
  await renderAuthenticatedClient(<AskPage />, {
    member: true,
    grants: [FQC_VIEW],
    config: { quality: { drafting: { modelEnabled: true } } },
    afterResponse: (request, response) => {
      if (!new URL(request.url).pathname.endsWith('/quality/ask')) return response;
      return answerResponse(403, {
        error: { code: 403, reason: 'QUALITY_ASK_REQUIRED', message: 'No access.' },
      });
    },
  });

  const input = await screen.findByRole('textbox', {}, { timeout: 15_000 });
  await userEvent.type(input, '查一下工单');
  const submit = await screen.findByRole('button', { name: /^Ask$/u }, { timeout: 15_000 });
  await waitFor(() => expect(submit).toBeEnabled(), { timeout: 15_000 });
  await userEvent.click(submit);

  const alert = await screen.findByRole('alert', {}, { timeout: 15_000 });
  expect(alert).toBeVisible();
  expect(alert).toHaveTextContent('You do not have access to quality Q&A.');
  expect(screen.queryByText(/The answer is a reading/u)).not.toBeInTheDocument();
}, 60_000);
