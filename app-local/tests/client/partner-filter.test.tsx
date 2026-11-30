import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { screen, waitFor } from '@testing-library/react';
import { type ReactElement, useState } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import { PartnerFilter } from '../../client/components/erp/partner-filter.js';
import enUS from '../../client/locales/en-US.js';
import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * 列表筛选行的往来单位 chip：值从地址栏进来时（比如从客户详情的「关联订单」跳转过来）
 * 选项列表里往往没有这一项，控件会把裸 id 画给用户。这里验证共享 PartnerFilter 的
 * 三条行为：解析出名称、无权限回落、同一 id 只请求一次。示例数据一律编造。
 */
const WAIT = { timeout: 15_000 };
const RESOLVED_ID = '06551f48-cc41-40fb-8de1-001122334455';
const DENIED_ID = '06551f49-cc41-40fb-8de1-001122334455';
const CACHED_ID = '06551f50-cc41-40fb-8de1-001122334455';
const PAGE = (...items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 100,
});

let handlers: Readonly<Record<string, (call: ApiCall) => unknown>>;
const api = vi.fn((call: ApiCall) => {
  const handler = handlers[`${call.method} ${call.path}`];
  return handler ? handler(call) : new Response(null, { status: 404 });
});

function Harness({
  kind,
  value,
  label,
}: {
  readonly kind: 'customer' | 'supplier';
  readonly value: string;
  readonly label: string;
}): ReactElement {
  const [current, setCurrent] = useState(value);
  return (
    <PartnerFilter
      kind={kind}
      label={label}
      value={current}
      options={[{ value: 'active-1', label: 'Sample Active Partner' }]}
      onChange={setCurrent}
    />
  );
}

async function mount(props: {
  readonly kind: 'customer' | 'supplier';
  readonly value: string;
  readonly label: string;
}) {
  return renderWithApp(<Harness {...props} />, {
    namespace: packageMetadata.name,
    namespaces: { [packageMetadata.name]: enUS },
    fetch: answerApi(api),
  });
}

const optionsCalls = (): ApiCall[] =>
  api.mock.calls
    .map(([call]) => call)
    .filter((call) => call.path === 'customers/options');

beforeEach(() => {
  handlers = {};
  api.mockClear();
});

it('shows the partner name in the chip when the options endpoint knows the id', async () => {
  handlers = {
    'GET customers/options': () =>
      PAGE(
        { id: 'active-1', code: 'CU202611300001', name: 'Sample Active Partner' },
        { id: RESOLVED_ID, code: 'CU202611300002', name: 'Sample Anchor Customer' },
      ),
  };
  await mount({ kind: 'customer', value: RESOLVED_ID, label: 'Customer' });
  const chip = await screen.findByRole('combobox', { name: 'Customer' }, WAIT);
  await waitFor(
    () => expect(chip).toHaveTextContent('Sample Anchor Customer'),
    WAIT,
  );
  expect(chip).not.toHaveTextContent(RESOLVED_ID);
});

it('falls back to the kind word with a short id when the session cannot read that side', async () => {
  handlers = {
    'GET customers/options': () => new Response(null, { status: 403 }),
  };
  await mount({ kind: 'customer', value: DENIED_ID, label: 'Customer' });
  const chip = await screen.findByRole('combobox', { name: 'Customer' }, WAIT);
  await waitFor(
    () => expect(chip).toHaveTextContent(`Customer ${DENIED_ID.slice(0, 8)}`),
    WAIT,
  );
  expect(chip).not.toHaveTextContent(DENIED_ID);
});

it('requests each id once and serves a second chip from the session cache', async () => {
  handlers = {
    'GET customers/options': () =>
      PAGE({ id: CACHED_ID, code: 'CU202611300003', name: 'Sample Repeat Customer' }),
  };
  await mount({ kind: 'customer', value: CACHED_ID, label: 'Customer' });
  const first = await screen.findByRole('combobox', { name: 'Customer' }, WAIT);
  await waitFor(
    () => expect(first).toHaveTextContent('Sample Repeat Customer'),
    WAIT,
  );
  // 同一个 id 再挂一颗 chip：走会话缓存，不补发请求。
  await mount({
    kind: 'customer',
    value: CACHED_ID,
    label: 'Customer Again',
  });
  const second = await screen.findByRole(
    'combobox',
    { name: 'Customer Again' },
    WAIT,
  );
  await waitFor(
    () => expect(second).toHaveTextContent('Sample Repeat Customer'),
    WAIT,
  );
  expect(optionsCalls()).toHaveLength(1);
});
