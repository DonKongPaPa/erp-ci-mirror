import type { ApiClient } from '@nocobase/app-client';
import { describe, expect, it, vi } from 'vitest';

import { FinanceClient } from '../../client/pages/finance/client.js';

/**
 * 钉住 saleOrderOptions() 真实发出的 URL。financeView 端点在 R-065.md:359 定为
 * GET /sales-orders/receivable；下拉的空关键词不能发成 ?q=（服务端 min(1) 会 400）。
 */
function fakeClient() {
  const request = vi.fn(async () => ({ items: [], total: 0, page: 1, pageSize: 100 }));
  const client = new FinanceClient({ request } as unknown as ApiClient);
  return { client, request };
}

function onlyCall(request: ReturnType<typeof vi.fn>) {
  expect(request).toHaveBeenCalledTimes(1);
  return request.mock.calls[0]![0] as { path: string; method?: string };
}

describe('财务窄读销售订单的请求 URL', () => {
  it('空关键词：路径与服务端 financeView 端点一致，且不带空的 q 参数', async () => {
    const { client, request } = fakeClient();
    await client.saleOrderOptions('');
    const call = onlyCall(request);
    expect(call.path).toBe('sales-orders/receivable?pageSize=100');
    expect(call.path).not.toContain('q=');
  });

  it('有关键词：原样编码到同一个端点', async () => {
    const { client, request } = fakeClient();
    await client.saleOrderOptions('XS-2026-0001');
    const call = onlyCall(request);
    expect(call.path).toBe('sales-orders/receivable?q=XS-2026-0001&pageSize=100');
  });
});
