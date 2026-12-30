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
import { BIZ_DICT_TYPES } from '../../server/providers/biz-dict.js';
import BizDictEditPage from '../../client/pages/biz-dict/edit.js';
import BizDictPage from '../../client/pages/biz-dict/index.js';
import BizDictNewPage from '../../client/pages/biz-dict/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * 业务字典页整版重做（分组改筛选、搜索做模糊、新建选分组）。
 * 真实应用 hook 与路由容器，只把 HTTP 换成夹具；示例取值一律编造。
 * 只读的人持 bizDict.view，维护的人持 bizDict.manage，显隐按动作而不是按角色名。
 */
const T = 15_000;
const WAIT = { timeout: T };
const manager: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const viewer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'bizDict' }, actions: ['view'] },
  ],
};
const readOnly: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [],
};

/** 页面文案就用应用自己的语言包；夹具只替换 HTTP，不另造一份译文。 */
const copy = { bizDict: enUS.bizDict };

/** 类型清单取服务端的真实白名单，页面漏一个分组就会红。 */
const types = BIZ_DICT_TYPES.map((dictType) => ({ dictType, label: `Group ${dictType}` }));

function entry(overrides: Record<string, unknown> = {}) {
  return {
    id: 'e1',
    dictType: 'tax_rate',
    code: 'RATE-13',
    name: 'Sample 13 percent',
    rate: 13,
    startDate: null,
    endDate: null,
    description: null,
    isDefault: true,
    sort: 1,
    status: 'active',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

const projectEntry = () =>
  entry({
    id: 'e2',
    dictType: 'project',
    code: 'PROJ-01',
    name: 'Sample project value',
    rate: null,
    isDefault: false,
    sort: 2,
  });

const page = (...items: Record<string, unknown>[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/biz-dict' element={<BizDictPage />}>
          <Route path='new' element={<BizDictNewPage />} />
          <Route path=':entryId/edit' element={<BizDictEditPage />} />
        </Route>
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: { ...enUS, ...copy } },
      fetch: answerApi(api),
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession });
        app.container.singleton(
          authorizationClientToken,
          (resolver) =>
            new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

const calls = (method: string) =>
  api.mock.calls.map(([call]) => call).filter((call) => call.method === method);
const notFound = () => new Response(null, { status: 404 });
const listCalls = () => calls('GET').filter((call) => call.path === 'biz-dict/entries');

/** jsdom 没有布局：按查询串回答断点，手机认 max-width。 */
function viewport(width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= 768 ? !query.includes('max-width') : query.includes('max-width'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

/** 默认夹具：混列两条不同分组的取值。 */
function mixedFixture(): void {
  answer = (call) => {
    if (call.method === 'GET' && call.path === 'biz-dict/types')
      return { items: types };
    if (call.method === 'GET' && call.path === 'biz-dict/entries')
      return page(entry(), projectEntry());
    return notFound();
  };
}

afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = notFound;
});

describe('R-072 / 整版重做：业务字典页', () => {
  it('默认混列所有分组，分组是下拉筛选而不是横向页签', async () => {
    mixedFixture();
    await renderAt('/biz-dict', viewer);

    // 先等到两条真实取值，再做「没有页签」的反向断言。
    expect(
      await screen.findByText('Sample 13 percent', {}, WAIT),
    ).toBeInTheDocument();
    expect(await screen.findByText('Sample project value', {}, WAIT)).toBeInTheDocument();
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(
      await screen.findByRole('combobox', { name: copy.bizDict.fields.group }, WAIT),
    ).toBeInTheDocument();
    // 多一列「所属分组」，混在一起也看得出每条属于哪组。
    const table = await screen.findByRole('table', {}, WAIT);
    expect(within(table).getByRole('columnheader', { name: 'Group' })).toBeVisible();
    expect(within(table).getByText('Group tax_rate')).toBeVisible();
    expect(within(table).getByText('Group project')).toBeVisible();
    // 默认不带分组条件。
    expect(listCalls()).not.toHaveLength(0);
    expect(listCalls().every((call) => call.query?.dictType === undefined)).toBe(true);
  });

  it('选一个分组后只看这一组，请求带上 dictType', async () => {
    answer = (call) => {
      if (call.path === 'biz-dict/types') return { items: types };
      if (call.path === 'biz-dict/entries')
        return call.query?.dictType === undefined
          ? page(entry(), projectEntry())
          : page(entry());
      return notFound();
    };
    await renderAt('/biz-dict', viewer);
    await screen.findByText('Sample 13 percent', {}, WAIT);

    await userEvent.click(
      screen.getByRole('combobox', { name: copy.bizDict.fields.group }),
    );
    await userEvent.click(
      await screen.findByRole('option', { name: 'Group tax_rate' }, WAIT),
    );

    expect(
      await screen.findByText('Sample 13 percent', {}, WAIT),
    ).toBeInTheDocument();
    await waitFor(
      () => expect(screen.queryByText('Sample project value')).not.toBeInTheDocument(),
      WAIT,
    );
    expect(listCalls().at(-1)?.query?.dictType).toBe('tax_rate');

    const chips = await screen.findByTestId('active-filter-chips', {}, WAIT);
    const remove = within(chips).getByRole('button', {
      name: 'Remove filter: Group tax_rate',
    });
    expect(remove).toBeVisible();
    await userEvent.click(remove);
    await waitFor(
      () => expect(listCalls().at(-1)?.query?.dictType).toBeUndefined(),
      WAIT,
    );
    expect(
      await screen.findByText('Sample project value', {}, WAIT),
    ).toBeVisible();
    expect(screen.queryByTestId('active-filter-chips')).not.toBeInTheDocument();
  });

  it('搜索框把模糊词送到服务端，文案写明码、名称与描述', async () => {
    mixedFixture();
    await renderAt('/biz-dict', viewer);
    const search = await screen.findByRole(
      'searchbox',
      { name: copy.bizDict.searchLabel },
      WAIT,
    );
    expect(search).toBeInTheDocument();
    expect(copy.bizDict.searchLabel).toMatch(/description|描述/u);

    await userEvent.type(search, '华东 钢板{Enter}');
    await waitFor(
      () => expect(listCalls().at(-1)?.query?.q).toBe('华东 钢板'),
      WAIT,
    );
  });

  it('新建弹窗必须先选字典类型，不选就拦住保存', async () => {
    answer = (call) => {
      if (call.path === 'biz-dict/types') return { items: types };
      if (call.path.startsWith('code-availability')) return { available: true };
      return notFound();
    };
    await renderAt('/biz-dict/new', manager);
    // 先等到真表单的字段，别把权限未落定时的「加载中」对话框当成目标。
    const code = await screen.findByRole('textbox', { name: 'Code' }, WAIT);
    const dialog = code.closest<HTMLElement>('[role="dialog"]')!;

    await userEvent.type(code, 'RATE-15');
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Name' }),
      'Sample 15 percent',
    );
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Create' }),
    );

    // 不选类型：保存被拦，错误落在类型字段下，且不发 POST。
    expect(
      await within(dialog).findByText(copy.bizDict.errors.typeRequired, {}, WAIT),
    ).toBeVisible();
    expect(calls('POST')).toHaveLength(0);

    await userEvent.click(
      within(dialog).getByRole('combobox', { name: copy.bizDict.form.group }),
    );
    await userEvent.click(
      await screen.findByRole('option', { name: 'Group tax_rate' }, WAIT),
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      const post = calls('POST').find((call) => call.path === 'biz-dict/entries');
      expect(post?.json).toEqual({
        dictType: 'tax_rate',
        code: 'RATE-15',
        name: 'Sample 15 percent',
      });
    }, WAIT);
  });

  it('从筛选进入新建会带出当前分组，但可以改选别的分组', async () => {
    answer = (call) => {
      if (call.path === 'biz-dict/types') return { items: types };
      if (call.path.startsWith('code-availability')) return { available: true };
      return notFound();
    };
    await renderAt('/biz-dict/new?dictType=tax_rate', manager);
    const code = await screen.findByRole('textbox', { name: 'Code' }, WAIT);
    const dialog = code.closest<HTMLElement>('[role="dialog"]')!;
    const select = await within(dialog).findByRole(
      'combobox',
      { name: copy.bizDict.form.group },
      WAIT,
    );
    expect(select).toHaveTextContent('Group tax_rate');

    await userEvent.click(select);
    await userEvent.click(
      await screen.findByRole('option', { name: 'Group project' }, WAIT),
    );
    await userEvent.type(
      await within(dialog).findByRole('textbox', { name: 'Code' }, WAIT),
      'PROJ-15',
    );
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Name' }),
      'Sample project 15',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      const post = calls('POST').find((call) => call.path === 'biz-dict/entries');
      expect(post?.json).toMatchObject({
        dictType: 'project',
        code: 'PROJ-15',
      });
    }, WAIT);
  });

  it('表格宽于容器时给出横向滚动提示，放得下时不提示', async () => {
    Object.defineProperty(Element.prototype, 'scrollWidth', {
      configurable: true,
      get: () => 16_558,
    });
    Object.defineProperty(Element.prototype, 'clientWidth', {
      configurable: true,
      get: () => 1_100,
    });
    try {
      mixedFixture();
      await renderAt('/biz-dict', viewer);
      expect(
        await screen.findByTestId('biz-dict-scroll-hint', {}, WAIT),
      ).toHaveTextContent(/横向滚动|scroll sideways/u);
    } finally {
      delete (Element.prototype as { scrollWidth?: unknown }).scrollWidth;
      delete (Element.prototype as { clientWidth?: unknown }).clientWidth;
    }
  });

  it('sends status=all while include deactivated is checked, status=active once it is unchecked', async () => {
    const active = entry();
    const inactive = entry({
      id: 'e2',
      code: 'RATE-05',
      name: 'Sample 5 percent (inactive)',
      status: 'inactive',
      sort: 2,
    });
    answer = (call) => {
      if (call.path === 'biz-dict/types') return { items: types };
      if (call.path === 'biz-dict/entries')
        return call.query?.status === 'all' ? page(active, inactive) : page(active);
      return notFound();
    };
    await renderAt('/biz-dict?dictType=tax_rate', manager);
    await screen.findByText(active.name, {}, WAIT);

    const lastListStatus = () => listCalls().at(-1)?.query?.status;
    expect(lastListStatus()).toBe('active');

    await userEvent.click(
      await screen.findByRole('checkbox', { name: 'Include deactivated' }, WAIT),
    );
    expect(await screen.findByText(inactive.name, {}, WAIT)).toBeInTheDocument();
    expect(lastListStatus()).toBe('all');

    await userEvent.click(
      screen.getByRole('checkbox', { name: 'Include deactivated' }),
    );
    await waitFor(
      () => expect(screen.queryByText(inactive.name)).not.toBeInTheDocument(),
      WAIT,
    );
    expect(lastListStatus()).toBe('active');
  });

  it('shows write entries only to a session holding bizDict.manage', async () => {
    mixedFixture();
    await renderAt('/biz-dict', viewer);
    await screen.findByText('Sample 13 percent', {}, WAIT);
    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: copy.bizDict.actions.new }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: `Actions for ${entry().name}` }),
      ).not.toBeInTheDocument();
    }, WAIT);

    await renderAt('/biz-dict', manager);
    expect(
      await screen.findByRole('button', { name: copy.bizDict.actions.new }, WAIT),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole(
        'button',
        { name: `Actions for ${entry().name}` },
        WAIT,
      ),
    ).toBeInTheDocument();
  });

  it('opens the edit dialog from the list row and saves a narrow PATCH body without a detail GET', async () => {
    const original = entry();
    answer = (call) => {
      if (call.path === 'biz-dict/types') return { items: types };
      if (call.path === 'biz-dict/entries') return page(original);
      if (call.method === 'PATCH' && call.path === 'biz-dict/entries/e1')
        return original;
      return notFound();
    };
    await renderAt('/biz-dict/e1/edit?dictType=tax_rate', manager);

    const name = await screen.findByRole('textbox', { name: 'Name' }, WAIT);
    const dialog = name.closest<HTMLElement>('[role="dialog"]')!;
    expect(name).toHaveValue('Sample 13 percent');
    const rate = await within(dialog).findByRole(
      'spinbutton',
      { name: 'Rate (%)' },
      WAIT,
    );
    expect(rate).toHaveValue(13);
    const save = await within(dialog).findByRole('button', { name: 'Save' }, WAIT);
    await userEvent.clear(name);
    await userEvent.type(name, 'Sample 14 percent');
    await userEvent.clear(rate);
    await userEvent.type(rate, '14');
    await userEvent.click(save);

    await waitFor(() => {
      const patch = calls('PATCH').find(
        (call) => call.path === 'biz-dict/entries/e1',
      );
      expect(patch?.json).toEqual({
        name: 'Sample 14 percent',
        rate: 14,
        isDefault: true,
        sort: 1,
      });
    }, WAIT);
    expect(
      calls('GET').some((call) => call.path === 'biz-dict/entries/e1'),
    ).toBe(false);
  });

  it('opens edit from the row menu without fetching a nonexistent detail endpoint', async () => {
    const original = entry();
    answer = (call) => {
      if (call.path === 'biz-dict/types') return { items: types };
      if (call.path === 'biz-dict/entries') return page(original);
      return notFound();
    };
    await renderAt('/biz-dict?dictType=tax_rate', manager);
    await screen.findByText(original.name, {}, WAIT);
    await userEvent.click(
      await screen.findByRole(
        'button',
        { name: `Actions for ${original.name}` },
        WAIT,
      ),
    );
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Edit' }, WAIT),
    );

    const name = await screen.findByRole('textbox', { name: 'Name' }, WAIT);
    expect(name).toHaveValue(original.name);
    expect(
      calls('GET').some((call) => call.path === 'biz-dict/entries/e1'),
    ).toBe(false);
  });

  it('reactivates a deactivated value through PATCH', async () => {
    const inactive = entry({ name: 'Sample 13 (inactive)', status: 'inactive' });
    answer = (call) => {
      if (call.path === 'biz-dict/types') return { items: types };
      if (call.path === 'biz-dict/entries')
        return call.query?.status === 'all' ? page(inactive) : page(entry());
      if (call.method === 'PATCH' && call.path === 'biz-dict/entries/e1')
        return entry();
      return notFound();
    };
    await renderAt('/biz-dict?dictType=tax_rate', manager);
    await userEvent.click(
      await screen.findByRole('checkbox', { name: 'Include deactivated' }, WAIT),
    );
    const menu = await screen.findByRole(
      'button',
      { name: `Actions for ${inactive.name}` },
      WAIT,
    );
    await userEvent.click(menu);
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Activate' }, WAIT),
    );

    await waitFor(() => {
      const patch = calls('PATCH').find(
        (call) => call.path === 'biz-dict/entries/e1',
      );
      expect(patch?.json).toEqual({ status: 'active' });
    }, WAIT);
  });

  it('deactivates through PATCH and never offers a delete', async () => {
    mixedFixture();
    await renderAt('/biz-dict?dictType=tax_rate', manager);
    const menu = await screen.findByRole(
      'button',
      { name: `Actions for ${entry().name}` },
      WAIT,
    );
    await userEvent.click(menu);
    await userEvent.click(
      await screen.findByRole('menuitem', { name: 'Deactivate' }, WAIT),
    );
    const confirm = await screen.findByRole('button', { name: 'Deactivate' }, WAIT);
    await userEvent.click(confirm);

    await waitFor(() => {
      const patch = calls('PATCH').find(
        (call) => call.path === 'biz-dict/entries/e1',
      );
      expect(patch?.json).toEqual({ status: 'inactive' });
    }, WAIT);
    expect(
      calls('DELETE').some((call) => call.path.startsWith('biz-dict/entries')),
    ).toBe(false);
  });

  it('RS-SET-007: 社媒类型行没有编辑与停用入口，直达编辑地址只显示锁定说明', async () => {
    const social = entry({
      id: 'sm1',
      dictType: 'social_media_type',
      code: 'SM-DEMO-1',
      name: 'Sample social type',
      rate: null,
      isDefault: false,
      sort: 3,
    });
    answer = (call) => {
      if (call.path === 'biz-dict/types') return { items: types };
      if (call.path === 'biz-dict/entries') return page(social, entry());
      return notFound();
    };
    await renderAt('/biz-dict', manager);
    // 先等到普通类型的行操作出现，证明表格已稳定；再断言社媒行没有入口。
    expect(
      await screen.findByRole('button', { name: `Actions for ${entry().name}` }, WAIT),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: `Actions for ${social.name}` }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: social.name }),
    ).not.toBeInTheDocument();
  });

  it('RS-SET-007: 社媒类型直达编辑地址不渲染保存表单', async () => {
    const social = entry({
      id: 'sm1',
      dictType: 'social_media_type',
      code: 'SM-DEMO-1',
      name: 'Sample social type',
      rate: null,
      isDefault: false,
      sort: 3,
    });
    answer = (call) => {
      if (call.path === 'biz-dict/types') return { items: types };
      if (call.path === 'biz-dict/entries') return page(social);
      return notFound();
    };
    await renderAt('/biz-dict/sm1/edit?dictType=social_media_type', manager);
    expect(await screen.findByText(copy.bizDict.form.locked, {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('does not show write entries to a session without any dictionary action', async () => {
    answer = (call) => {
      if (call.path === 'biz-dict/types') return { items: types };
      if (call.path === 'biz-dict/entries') return page(entry());
      return notFound();
    };
    await renderAt('/biz-dict?dictType=tax_rate', readOnly);

    expect(await screen.findByText('Sample 13 percent', {}, WAIT)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: copy.bizDict.actions.new }),
    ).not.toBeInTheDocument();
  });

  it('字典条目编码失焦查重：带字典类型查询，占用时红字落在编码框下且保存不可用', async () => {
    const taken = 'That code is already in use. Choose another one.';
    const seen: string[] = [];
    answer = (call) => {
      if (call.method === 'GET' && call.path.startsWith('code-availability')) {
        seen.push(
          `${String(call.query?.type ?? '')}:${String(call.query?.dictType ?? '')}:${String(call.query?.code ?? '')}`,
        );
        return { available: call.query?.code !== 'RATE-13' };
      }
      if (call.path === 'biz-dict/types') return { items: types };
      return notFound();
    };
    await renderAt('/biz-dict/new?dictType=tax_rate', manager);
    const code = await screen.findByRole('textbox', { name: 'Code' }, WAIT);
    const create = screen.getByRole('button', { name: 'Create' });

    await userEvent.type(code, 'RATE-13');
    await userEvent.tab();
    const field = code.closest<HTMLElement>('[data-slot="field"]')!;
    expect(await within(field).findByText(taken, {}, WAIT)).toBeVisible();
    await waitFor(() => expect(create).toBeDisabled(), WAIT);
    expect(seen).toEqual(['bizDictEntry:tax_rate:RATE-13']);

    await userEvent.clear(code);
    await userEvent.type(code, 'RATE-15');
    await userEvent.tab();
    await waitFor(
      () => expect(seen).toEqual([
        'bizDictEntry:tax_rate:RATE-13',
        'bizDictEntry:tax_rate:RATE-15',
      ]),
      WAIT,
    );
    await waitFor(
      () => expect(within(field).queryByText(taken)).not.toBeInTheDocument(),
      WAIT,
    );
    await waitFor(() => expect(create).toBeEnabled(), WAIT);
    expect(calls('POST')).toHaveLength(0);
  });

  it('RS-IQC-010 / RS-SET-003 / RS-SET-017：所有类型都在分组筛选里，包括质检、客户级别与订单选项五类', async () => {
    answer = (call) => {
      if (call.path === 'biz-dict/types') return { items: types };
      if (call.path === 'biz-dict/entries') return page();
      return notFound();
    };
    await renderAt('/biz-dict', manager);
    await userEvent.click(
      await screen.findByRole('combobox', { name: copy.bizDict.fields.group }, WAIT),
    );
    for (const dictType of [
      'quality_item',
      'quality_checklist',
      'customer_level',
      'seal_type',
      'quotation_method',
      'logistics_company',
      'delivery_method',
      'trade_terms',
    ]) {
      expect(
        await screen.findByRole('option', { name: `Group ${dictType}` }, WAIT),
      ).toBeVisible();
    }
    expect(await screen.findByText(copy.bizDict.empty, {}, WAIT)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: copy.bizDict.actions.new }),
    ).toBeInTheDocument();
  });

  it('手机卡片：名称 + 状态 + 分组 + 码/税率，其余列不上卡', async () => {
    viewport(375);
    answer = (call) => {
      if (call.path === 'biz-dict/types') return { items: types };
      if (call.path === 'biz-dict/entries')
        return page(entry({ description: 'Hidden description', sort: 7 }));
      return notFound();
    };
    await renderAt('/biz-dict?dictType=tax_rate', manager);

    const title = await screen.findByRole(
      'link',
      { name: 'Sample 13 percent' },
      WAIT,
    );
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    const card = title.closest('li')!;
    expect(title).toHaveAttribute('href', '/biz-dict/e1/edit?dictType=tax_rate');
    expect(within(card).getByText('Active')).toBeVisible();
    expect(within(card).getByText('Code')).toBeVisible();
    expect(within(card).getByText('RATE-13')).toBeVisible();
    expect(within(card).getByText('Rate (%)')).toBeVisible();
    expect(within(card).getByText('13')).toBeVisible();
    expect(within(card).getAllByRole('term')).toHaveLength(3);
    expect(within(card).getByText('Group')).toBeVisible();
    expect(within(card).getByText('Group tax_rate')).toBeVisible();
    expect(within(card).getByRole('button', {
      name: 'Actions for Sample 13 percent',
    })).toBeVisible();
    for (const hidden of [
      'Name', 'Sort', '7', 'Description', 'Hidden description',
      'Default value', 'Status',
    ]) {
      expect(within(card).queryByText(hidden)).toBeNull();
    }
  });
});
