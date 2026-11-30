import { renderWithApp } from '@nocobase/app-testing/client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import DesignSamplesPage from '../../client/extensions/dev-design-samples/index.js';
import { pageUIItem } from '../../client/extensions/dev-design-samples/ai-demo.js';
import { readSampleQuery } from '../../client/extensions/dev-design-samples/model.js';
import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';

const namespace = '@nocobase/design-samples-v2-test';
const namespaces = {
  [namespace]: {
    'en-US': async () => ({ default: enUS }),
    'zh-CN': async () => ({ default: zhCN }),
  },
};

const WAIT = { timeout: 15_000 };

/** jsdom 没有布局：matchMedia 按用例给的视口回答；1280 那条给 AI 面板用。 */
function stubViewport(phone: boolean, width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('767')
      ? phone
      : query.includes('1280')
        ? width >= 1280
        : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element): void {
        this.callback(
          [
            {
              target,
              contentRect: { width },
            } as unknown as ResizeObserverEntry,
          ],
          this as unknown as ResizeObserver,
        );
      }
      unobserve(): void {}
      disconnect(): void {}
    },
  );
}

function LocationProbe() {
  const location = useLocation();
  return (
    <output data-testid='location'>
      {location.pathname}
      {location.search}
    </output>
  );
}

async function renderPage(route = '/dev/design-samples/list') {
  return renderWithApp(
    <>
      <DesignSamplesPage />
      <LocationProbe />
    </>,
    { namespace, namespaces, locale: 'zh-CN', route },
  );
}

async function waitForCount(count: number): Promise<void> {
  await screen.findByText(`共 ${count} 条`, {}, WAIT);
}

function searchOf(): URLSearchParams {
  const location = screen.getByTestId('location').textContent ?? '';
  return new URLSearchParams(location.split('?')[1] ?? '');
}

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('R-101 第二版：档案选择器（桌面 Dialog / 窄屏全高 Sheet）', () => {
  it('桌面：搜索、多选、勾选与确定落到逗号 id；chip 可整条去掉', async () => {
    stubViewport(false, 1440);
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^筛选/u }));
    await screen.findByTestId('filter-popover', {}, WAIT);
    await user.click(screen.getByRole('button', { name: '供应商' }));

    const dialog = await screen.findByTestId(
      'filter-supplier-dialog',
      {},
      WAIT,
    );
    expect(dialog).toHaveAttribute('role', 'dialog');
    const searchBox = within(dialog).getByRole('searchbox', {
      name: '搜索名称或编码',
    });
    await user.type(searchBox, '北岭');
    await waitFor(
      () =>
        expect(
          within(dialog).queryByTestId('filter-supplier-option-sup-1'),
        ).toBeNull(),
      WAIT,
    );
    await user.click(
      await within(dialog).findByTestId(
        'filter-supplier-option-sup-3',
        {},
        WAIT,
      ),
    );
    await user.click(
      await within(dialog).findByTestId(
        'filter-supplier-option-sup-4',
        {},
        WAIT,
      ),
    );
    expect(
      await within(dialog).findByTestId('filter-supplier-selected', {}, WAIT),
    ).toHaveTextContent('北岭金属制品（样例）');
    await user.click(within(dialog).getByRole('button', { name: '确定' }));

    await waitFor(
      () => expect(searchOf().get('supplierIds')).toBe('sup-3,sup-4'),
      WAIT,
    );
    await waitForCount(16);
    const trigger = await screen.findByRole('button', { name: '供应商' }, WAIT);
    await waitFor(() => expect(trigger).toHaveTextContent('已选 2 家'), WAIT);
    const chips = await screen.findByTestId('active-filter-chips', {}, WAIT);
    expect(within(chips).getByText('供应商：2 家')).toBeVisible();
    await user.click(
      await within(chips).findByRole(
        'button',
        { name: '移除筛选：供应商：2 家' },
        WAIT,
      ),
    );
    await waitForCount(48);
    expect(searchOf().get('supplierIds')).toBeNull();
  });

  it('窄屏：全高 Sheet 里搜索多选，确定后 chip 与 URL 一致，不再出现 Combobox 弹层', async () => {
    stubViewport(true, 375);
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^筛选/u }));
    const filterSheet = await screen.findByTestId('filter-sheet', {}, WAIT);
    await user.click(
      within(filterSheet).getByRole('button', { name: '供应商' }),
    );
    const sheet = await screen.findByTestId('filter-supplier-sheet', {}, WAIT);
    expect(sheet).toHaveAttribute('data-side', 'bottom');
    expect(sheet.className).toContain('h-dvh!');
    const options = within(sheet).getByTestId('filter-supplier-options');
    expect(options).toHaveClass('overflow-y-auto', 'p-2');
    const searchBox = within(sheet).getByRole('searchbox', {
      name: '搜索名称或编码',
    });
    // 列表先停在中间，再搜索：搜索必须把列表滚回顶部（首行完整可见）。
    options.scrollTop = 12;
    await user.type(searchBox, '北岭');
    expect(options.scrollTop).toBe(0);
    await user.click(
      await within(sheet).findByTestId(
        'filter-supplier-option-sup-3',
        {},
        WAIT,
      ),
    );
    await user.click(
      await within(sheet).findByTestId(
        'filter-supplier-option-sup-4',
        {},
        WAIT,
      ),
    );
    await user.click(within(sheet).getByRole('button', { name: '确定' }));
    await waitForCount(16);
    expect(searchOf().get('supplierIds')).toBe('sup-3,sup-4');

    const handlerTrigger = await within(filterSheet).findByRole(
      'button',
      { name: '采购员' },
      WAIT,
    );
    await user.click(handlerTrigger);
    const handlerSheet = await screen.findByTestId(
      'filter-handler-sheet',
      {},
      WAIT,
    );
    await user.type(
      within(handlerSheet).getByRole('searchbox', { name: '搜索名称或编码' }),
      '演示·',
    );
    await user.click(
      await within(handlerSheet).findByTestId(
        'filter-handler-option-usr-1',
        {},
        WAIT,
      ),
    );
    await user.click(
      await within(handlerSheet).findByTestId(
        'filter-handler-option-usr-2',
        {},
        WAIT,
      ),
    );
    await user.click(
      within(handlerSheet).getByRole('button', { name: '确定' }),
    );
    await waitFor(
      () => expect(searchOf().get('handlerUserIds')).toBe('usr-1,usr-2'),
      WAIT,
    );
    const chips = await screen.findByTestId('active-filter-chips', {}, WAIT);
    expect(within(chips).getByText('采购员：2 人')).toBeVisible();
    expect(document.querySelector('[data-slot="combobox-content"]')).toBeNull();
  });

  it('选择器里「清空」后确定：条件清掉，结果回到全量', async () => {
    stubViewport(false, 1440);
    await renderPage('/dev/design-samples/list?supplierIds=sup-1%2Csup-2');
    const user = userEvent.setup();
    await waitForCount(16);
    await user.click(screen.getByRole('button', { name: /^筛选/u }));
    await user.click(screen.getByRole('button', { name: '供应商' }));
    const dialog = await screen.findByTestId(
      'filter-supplier-dialog',
      {},
      WAIT,
    );
    await user.click(within(dialog).getByRole('button', { name: '清空' }));
    await user.click(within(dialog).getByRole('button', { name: '确定' }));
    await waitForCount(48);
    expect(searchOf().get('supplierIds')).toBeNull();
  });
});

describe('R-101 第二版：预设场景把多条件一起填上', () => {
  it('三个场景各自套用一组条件，条数与说明一致', async () => {
    stubViewport(false, 1440);
    await renderPage();
    const user = userEvent.setup();
    const section = await screen.findByTestId('preset-scenarios', {}, WAIT);

    await user.click(
      await within(section).findByTestId(
        'preset-partial-two-suppliers',
        {},
        WAIT,
      ),
    );
    await waitForCount(3);
    expect(searchOf().get('status')).toBe('partial');
    expect(searchOf().get('supplierIds')).toBe('sup-1,sup-2');
    expect(searchOf().get('dateFrom')).toBe('2026-11-05');
    expect(searchOf().get('dateTo')).toBe('2026-11-12');
    let chips = await screen.findByTestId('active-filter-chips', {}, WAIT);
    expect(within(chips).getByText('部分到货')).toBeVisible();
    expect(within(chips).getByText('供应商：2 家')).toBeVisible();
    expect(
      within(chips).getByText('日期 2026-11-05 至 2026-11-12'),
    ).toBeVisible();

    await user.click(
      await within(section).findByTestId(
        'preset-cancelled-over-5000',
        {},
        WAIT,
      ),
    );
    await waitForCount(3);
    expect(searchOf().get('status')).toBe('cancelled');
    expect(searchOf().get('amountMin')).toBe('5000');
    expect(searchOf().get('supplierIds')).toBeNull();
    chips = await screen.findByTestId('active-filter-chips', {}, WAIT);
    expect(within(chips).getByText('已取消')).toBeVisible();
    expect(within(chips).getByText('金额 ≥ 5000')).toBeVisible();

    await user.click(
      await within(section).findByTestId(
        'preset-buyer-ordered-this-week',
        {},
        WAIT,
      ),
    );
    await waitForCount(4);
    expect(searchOf().get('handlerUserIds')).toBe('usr-2');
    expect(searchOf().get('dateFrom')).toBe('2026-11-09');
    chips = await screen.findByTestId('active-filter-chips', {}, WAIT);
    expect(within(chips).getByText('演示·采购乙')).toBeVisible();
    expect(within(chips).getByText('已下单')).toBeVisible();
  });

  it('窄屏预设是一行横滑 chip：按钮只写场景名，等价说明在下面一行', async () => {
    stubViewport(true, 375);
    await renderPage();
    const user = userEvent.setup();
    const section = await screen.findByTestId('preset-scenarios', {}, WAIT);
    const chipsRow = await within(section).findByTestId(
      'preset-chips',
      {},
      WAIT,
    );
    expect(chipsRow).toHaveClass('overflow-x-auto');
    const first = await within(section).findByTestId(
      'preset-partial-two-suppliers',
      {},
      WAIT,
    );
    expect(first).toHaveTextContent(/^部分到货的两家供应商$/u);
    expect(first).not.toHaveTextContent('等价于');
    expect(within(section).getByTestId('preset-equivalent')).toHaveTextContent(
      '点场景套用一组条件',
    );

    await user.click(first);
    await waitForCount(3);
    expect(first).toHaveAttribute('aria-pressed', 'true');
    expect(
      await within(section).findByText(/^等价于：部分到货/u, {}, WAIT),
    ).toBeVisible();
    expect(within(section).getByTestId('preset-equivalent')).toHaveTextContent(
      '供应商：2 家',
    );
  });
});

describe('R-101 第二版：列表页的 AI 查询（假面板，不联网）', () => {
  it('桌面：底部提问条 → 停靠面板 → 条件草案 → 应用为筛选；不发任何请求', async () => {
    stubViewport(false, 1440);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await renderPage();
    const user = userEvent.setup();

    const dock = await screen.findByTestId('ai-dock', {}, WAIT);
    expect(dock).toHaveAttribute('data-expanded', 'false');
    const input = within(dock).getByLabelText('问任何事…');
    await user.click(input);
    expect(dock).toHaveAttribute('data-expanded', 'true');
    const suggestions = await screen.findByTestId('ai-suggestions', {}, WAIT);
    expect(within(suggestions).getAllByRole('button')).toHaveLength(4);
    await user.click(within(suggestions).getAllByRole('button')[0]!);

    const panel = await screen.findByTestId('ai-panel', {}, WAIT);
    expect(panel).toHaveAttribute('data-mode', 'docked');
    expect(within(panel).getByText('演示：不联网')).toBeVisible();
    expect(await within(panel).findByText(/共 5 张/u, {}, WAIT)).toBeVisible();
    const draft = await within(panel).findByTestId('ai-draft', {}, WAIT);
    expect(within(draft).getByText('部分到货')).toBeVisible();
    expect(
      within(draft).getByText('日期 2026-11-08 至 2026-11-12'),
    ).toBeVisible();
    await user.click(within(draft).getByTestId('ai-apply'));

    await waitForCount(5);
    expect(searchOf().get('status')).toBe('partial');
    expect(searchOf().get('dateFrom')).toBe('2026-11-08');
    expect(searchOf().get('dateTo')).toBe('2026-11-12');
    const chips = await screen.findByTestId('active-filter-chips', {}, WAIT);
    expect(within(chips).getByText('部分到货')).toBeVisible();
    expect(
      await within(panel).findByTestId('ai-applied', {}, WAIT),
    ).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();

    await user.click(within(panel).getByTestId('ai-mode-toggle'));
    const expandedPanel = await screen.findByTestId('ai-panel', {}, WAIT);
    expect(expandedPanel).toHaveAttribute('data-mode', 'expanded');
    await user.click(within(expandedPanel).getByTestId('ai-close'));
    await waitFor(
      () => expect(screen.queryByTestId('ai-panel')).not.toBeInTheDocument(),
      WAIT,
    );
    expect(await screen.findByTestId('ai-dock', {}, WAIT)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('快捷键 Ctrl+J 开关面板，历史视图列出问过的问题', async () => {
    stubViewport(false, 1440);
    await renderPage();
    const user = userEvent.setup();
    await user.keyboard('{Control>}j{/Control}');
    const panel = await screen.findByTestId('ai-panel', {}, WAIT);
    const suggestions = await within(panel).findByTestId(
      'ai-suggestions',
      {},
      WAIT,
    );
    await user.click(within(suggestions).getAllByRole('button')[1]!);
    await user.click(within(panel).getByTestId('ai-history-toggle'));
    expect(
      await within(panel).findByText('金额 7000 以上的单子有哪些？', {}, WAIT),
    ).toBeVisible();
    expect(
      within(panel).getByText(
        '演示只记录本标签页问过的问题；真实面板列出服务端的会话。',
      ),
    ).toBeVisible();
    await user.click(within(panel).getByTestId('ai-close'));
    await waitFor(
      () => expect(screen.queryByTestId('ai-panel')).not.toBeInTheDocument(),
      WAIT,
    );
  });

  it('窄屏：没有底部提问条，工具条图标打开全屏面板；应用后条件落到同一套 chip', async () => {
    stubViewport(true, 375);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await renderPage();
    const user = userEvent.setup();
    expect(screen.queryByTestId('ai-dock')).not.toBeInTheDocument();
    await user.click(await screen.findByTestId('ai-open', {}, WAIT));
    const panel = await screen.findByTestId('ai-panel', {}, WAIT);
    expect(panel).toHaveAttribute('data-mode', 'expanded');
    expect(panel.className).toContain('h-dvh');
    const suggestions = await within(panel).findByTestId(
      'ai-suggestions',
      {},
      WAIT,
    );
    await user.click(within(suggestions).getAllByRole('button')[2]!);
    const draft = await within(panel).findByTestId('ai-draft', {}, WAIT);
    expect(within(draft).getByText('供应商：2 家')).toBeVisible();
    expect(within(draft).getByText('已下单')).toBeVisible();
    expect(within(draft).getByText('部分到货')).toBeVisible();
    await user.click(within(draft).getByTestId('ai-apply'));
    await waitForCount(8);
    expect(searchOf().get('supplierIds')).toBe('sup-1,sup-2');
    expect(searchOf().get('status')).toBe('ordered,partial');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('页面上下文只带 id、条件与计数，不带姓名与联系方式', () => {
    const query = readSampleQuery(
      new URLSearchParams('supplierIds=sup-1%2Csup-2&status=partial&q=钢板'),
    );
    const item = pageUIItem(query, 8);
    expect(item.kind).toBe('design-sample-list');
    expect(item.id).toBe('purchase-orders');
    expect(item.filters.supplierIds).toBe('sup-1,sup-2');
    expect(item.resultCount).toBe(8);
    const keys = JSON.stringify(item);
    expect(keys).not.toContain('华东精工材料');
    expect(keys).not.toContain('演示·');
    expect(keys).not.toContain('@');
  });
});
