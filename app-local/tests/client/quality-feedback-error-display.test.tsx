import type { PermissionGrant } from '@nocobase/authorization/core';
import { screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import zhCN from '../../client/locales/zh-CN.ts';
import QualityPage from '../../client/pages/quality/index.js';
import { createAuthenticatedClientRenderer } from '../helpers/authenticated-client.js';

/**
 * 审查 #10：质量页原先在读取失败时把 `error.message` / `String(error)` 直接贴到页面，
 * 服务端原文是英文「Quality rule violated…」。这里从页面全文验证：已收录的码翻成中文，
 * 没收录的码只显示通用提示，两样都不把原码或英文原话端给用户。
 */
const renderShared = createAuthenticatedClientRenderer();

const viewGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'fqc' },
  actions: [
    {
      action: 'view',
      policy: {
        type: 'composite',
        scopes: {
          fqcMessages: 'allRecords',
          fqcScreenings: 'allRecords',
          fqcTickets: 'allRecords',
          fqcScreeningReviews: 'allRecords',
          fqcRoutingRules: 'allRecords',
        },
      },
    },
  ],
};

/** 只把工单列表的读取换成带原因码的 400，其余请求照真实服务端走。 */
function renderWithTicketReason(reason: string) {
  return renderShared(<QualityPage />, {
    route: '/quality',
    locale: 'zh-CN',
    member: true,
    grants: [viewGrant],
    afterResponse: (request, response) => {
      const url = new URL(request.url);
      if (
        request.method === 'GET' &&
        url.pathname.endsWith('/api/quality/tickets')
      ) {
        const message = `Quality rule violated: ${reason}`;
        return new Response(
          JSON.stringify({
            error: { status: 'INVALID_ARGUMENT', reason, message },
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        );
      }
      return response;
    },
  });
}

it('已收录规则码：页面显示对应的中文，不带英文原话', async () => {
  const view = await renderWithTicketReason('INVALID_DATE_RANGE');
  try {
    const text = await screen.findByText(
      zhCN.quality.ticketErrors.INVALID_DATE_RANGE,
      {},
      { timeout: 15_000 },
    );
    expect(text).toBeVisible();
    const fullText = document.body.textContent ?? '';
    expect(fullText).not.toContain('INVALID_DATE_RANGE');
    expect(fullText.toLowerCase()).not.toContain('rule violated');
  } finally {
    view.unmount();
  }
}, 60_000);

it('未知规则码：页面只显示通用提示，全文不含原码与 rule violated', async () => {
  // 放行与恢复都放在 finally 里，别让失败的断言把 console 替身留在全局。
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const view = await renderWithTicketReason('BRAND_NEW_CODE');
    try {
      const text = await screen.findByText(
        zhCN.quality.ticketErrors.generic,
        {},
        { timeout: 15_000 },
      );
      expect(text).toBeVisible();
      const fullText = document.body.textContent ?? '';
      expect(fullText).not.toContain('BRAND_NEW_CODE');
      expect(fullText.toLowerCase()).not.toContain('rule violated');
      expect(spy).toHaveBeenCalledWith(
        expect.stringContaining('BRAND_NEW_CODE'),
      );
    } finally {
      view.unmount();
    }
  } finally {
    spy.mockRestore();
  }
}, 60_000);
