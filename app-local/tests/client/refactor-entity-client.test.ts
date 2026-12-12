/**
 * 工厂生成的四个标准动作与三个页面保留的非标准动作：断言实际路径、方法与请求体，
 * 迁移前后行为必须逐字节一致。
 */
import type { ApiClient } from '@nocobase/app-client';
import { describe, expect, it, vi } from 'vitest';

import { createEntityClient } from '../../client/lib/entity-client';
import { ProductUnitsClient } from '../../client/pages/product-units/client';
import { ShiftsClient } from '../../client/pages/shifts/client';
import { WarehousesClient } from '../../client/pages/warehouses/client';

function fakeApi() {
  const request = vi.fn(async () => ({ items: [], total: 0 }));
  return { api: { request } as unknown as ApiClient, request };
}

describe('createEntityClient', () => {
  it('builds the four standard CRUD calls from one base path', async () => {
    const { api, request } = fakeApi();
    class DemoClient extends createEntityClient<
      { id: string },
      { name: string },
      { name?: string }
    >('demo') {}
    const client = new DemoClient(api);

    await client.list({ q: 'a b', page: 2, empty: '', skip: undefined });
    expect(request).toHaveBeenLastCalledWith({ path: 'demo?q=a+b&page=2' });
    await client.get('a/b');
    expect(request).toHaveBeenLastCalledWith({ path: 'demo/a%2Fb' });
    await client.create({ name: 'One' });
    expect(request).toHaveBeenLastCalledWith({
      path: 'demo',
      method: 'POST',
      json: { name: 'One' },
    });
    await client.update('d1', { name: 'Two' });
    expect(request).toHaveBeenLastCalledWith({
      path: 'demo/d1',
      method: 'PATCH',
      json: { name: 'Two' },
    });
  });

  it('keeps the non-standard actions on each migrated page', async () => {
    const { api, request } = fakeApi();
    const shifts = new ShiftsClient(api);
    await shifts.list({ page: 1, includeInactive: false });
    expect(request).toHaveBeenLastCalledWith({ path: 'shifts?page=1' });
    await shifts.list({ page: 1, includeInactive: true });
    expect(request).toHaveBeenLastCalledWith({
      path: 'shifts?page=1&includeInactive=true',
    });
    await shifts.copyAndDeactivate('s/1', {
      id: 's2',
      title: 'Late',
      startMinute: 0,
      endMinute: 480,
    });
    expect(request).toHaveBeenLastCalledWith({
      path: 'shifts/s%2F1/copy',
      method: 'POST',
      json: {
        id: 's2',
        title: 'Late',
        startMinute: 0,
        endMinute: 480,
      },
    });
    await shifts.deactivate('s1');
    expect(request).toHaveBeenLastCalledWith({
      path: 'shifts/s1/deactivate',
      method: 'POST',
    });

    const units = new ProductUnitsClient(api);
    await units.lookup('U/1');
    expect(request).toHaveBeenLastCalledWith({
      path: 'product-units/lookup?code=U%2F1',
    });
    await units.voidUnit('u1', 'damaged');
    expect(request).toHaveBeenLastCalledWith({
      path: 'product-units/u1/void',
      method: 'POST',
      json: { reason: 'damaged' },
    });
    await units.traceByBatch({
      itemId: 'i1',
      batchNo: 'B 1',
      page: 1,
      pageSize: 20,
    });
    expect(request).toHaveBeenLastCalledWith({
      path: 'product-units/trace-by-batch?itemId=i1&batchNo=B+1&page=1&pageSize=20',
    });

    const warehouses = new WarehousesClient(api);
    await warehouses.list({ status: 'active' });
    expect(request).toHaveBeenLastCalledWith({
      path: 'warehouses?status=active',
    });
  });
});
