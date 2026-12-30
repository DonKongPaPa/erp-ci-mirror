import { renderWithApp } from '@nocobase/app-testing/client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import DesignSamplesPage from '../../client/extensions/dev-design-samples/index.js';
import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';

const namespace = '@nocobase/design-samples-test';
const namespaces = {
  [namespace]: {
    'en-US': async () => ({ default: enUS }),
    'zh-CN': async () => ({ default: zhCN }),
  },
};

const WAIT = { timeout: 15_000 };

/** jsdom 没有布局：window 的 matchMedia 与容器宽度都按用例给的值回答。 */
function stubViewport(phone: boolean, width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: phone && query.includes('767'),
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

async function search(user: ReturnType<typeof userEvent.setup>, text: string) {
  const box = screen.getByRole('searchbox');
  await user.clear(box);
  await user.type(box, text);
  return box;
}

async function waitForCount(count: number): Promise<void> {
  await screen.findByText(`共 ${count} 条`, {}, WAIT);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('R-101 打样页：渲染与模糊搜索', () => {
  it('默认是打样模式，48 张采购订单分页显示；宽屏进入时搜索框已聚焦', async () => {
    stubViewport(false, 1200);
    await renderPage();
    const searchBox = await screen.findByRole('searchbox', {}, WAIT);
    await waitFor(() => expect(searchBox).toHaveFocus(), WAIT);
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getAllByRole('row').length).toBeGreaterThan(1);
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/dev/design-samples/list',
    );
  });

  it('包含匹配、大小写不敏感、多个词同时满足，命中片段高亮', async () => {
    stubViewport(false, 1200);
    await renderPage();
    const user = userEvent.setup();
    const box = screen.getByRole('searchbox');

    await user.type(box, 'cg-20261101');
    await waitForCount(4);
    expect(document.querySelectorAll('mark').length).toBeGreaterThan(0);

    await search(user, '华东 螺栓');
    await waitForCount(5);
    const marks = [...document.querySelectorAll('mark')].map(
      (mark) => mark.textContent,
    );
    expect(marks).toEqual(expect.arrayContaining(['华东', '螺栓']));

    await search(user, '  液压机  ');
    await waitForCount(7);
  });

  it('URL 回填：状态多选、金额区间与日期区间都从地址栏恢复', async () => {
    stubViewport(false, 1200);
    await renderPage(
      '/dev/design-samples/list?status=draft%2Cordered&amountMin=1900&amountMax=2000&dateFrom=2026-11-01&dateTo=2026-11-02',
    );
    await waitForCount(1);
    const chips = await screen.findByTestId('active-filter-chips', {}, WAIT);
    expect(within(chips).getByText('草稿')).toBeVisible();
    expect(within(chips).getByText('已下单')).toBeVisible();
    expect(within(chips).getByText('金额 1900 – 2000')).toBeVisible();
    expect(within(chips).getByText('日期 2026-11-01 至 2026-11-02')).toBeVisible();
  });

  it('无命中时给明确空态，搜索词留在框里', async () => {
    stubViewport(false, 1200);
    await renderPage();
    const user = userEvent.setup();
    await search(user, 'zzz-不存在');
    expect(await screen.findByText('无结果', {}, WAIT)).toBeInTheDocument();
    expect(screen.getByRole('searchbox')).toHaveValue('zzz-不存在');
  });

  it('搜索词写进地址栏，后退时由 URL 恢复', async () => {
    stubViewport(false, 1200);
    const view = await renderPage();
    const user = userEvent.setup();
    await search(user, '液压机');
    await waitFor(
      () => {
        const params = new URLSearchParams(
          screen.getByTestId('location').textContent?.split('?')[1] ?? '',
        );
        expect(params.get('q')).toBe('液压机');
      },
      WAIT,
    );
    await view.unmount();
  });
});

describe('R-101 打样页：筛选等于高级搜索', () => {
  it('状态多选立即生效，chip 可单独去掉，清空后回到全量', async () => {
    stubViewport(false, 1200);
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '筛选' }));
    expect(
      await screen.findByTestId('filter-popover', {}, WAIT),
    ).toBeInTheDocument();
    const draft = await screen.findByTestId('status-chip-draft', {}, WAIT);
    await user.click(draft);
    await waitForCount(6);
    const ordered = await screen.findByTestId('status-chip-ordered', {}, WAIT);
    await user.click(ordered);
    await waitForCount(18);
    expect(
      await screen.findByTestId('filter-badge', {}, WAIT),
    ).toHaveTextContent('2');

    const chips = await screen.findByTestId('active-filter-chips', {}, WAIT);
    expect(await within(chips).findByText('草稿', {}, WAIT)).toBeVisible();
    await user.click(
      await within(chips).findByRole(
        'button',
        { name: '移除筛选：草稿' },
        WAIT,
      ),
    );
    await waitForCount(12);
    expect(
      await screen.findByTestId('filter-badge', {}, WAIT),
    ).toHaveTextContent('1');

    await user.click(
      await within(
        await screen.findByTestId('active-filter-chips', {}, WAIT),
      ).findByRole('button', { name: '清空' }, WAIT),
    );
    await waitForCount(48);
    await waitFor(
      () => expect(screen.queryByTestId('filter-badge')).not.toBeInTheDocument(),
      WAIT,
    );
  });

  it('金额区间含端点，只填一端就是单边', async () => {
    stubViewport(false, 1200);
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '筛选' }));
    const min = await screen.findByLabelText('金额 从', {}, WAIT);
    await user.type(min, '2000');
    await waitForCount(42);
    const max = await screen.findByLabelText('金额 到', {}, WAIT);
    await user.type(max, '2500');
    await waitForCount(3);
  });

  it('窄屏卡片：两列字段网格、空值不占位、⋮ 热区至少 40px', async () => {
    stubViewport(true, 420);
    await renderPage();
    const user = userEvent.setup();
    const card = await screen.findByTestId('order-card-order-31', {}, WAIT);
    const grid = within(card).getByTestId('dense-card-grid');
    expect(grid).toHaveClass('grid-cols-2');
    // order-31（默认按日期倒序的第一页）没有最迟到货、没有项目：这两格整个不渲染，不占位。
    expect(within(card).queryByText('最迟到货')).toBeNull();
    expect(within(card).queryByText('项目')).toBeNull();
    expect(within(card).getByText('单据日期')).toBeVisible();
    expect(within(card).getByText('演示·计划甲')).toBeVisible();
    // 第二行左边固定是对方单位（供应商），网格里不再重复它。
    expect(within(card).getByText('华东精工材料（样例）')).toBeVisible();
    expect(within(card).queryByText('供应商')).toBeNull();
    const actions = within(card).getByTestId('dense-card-actions');
    expect(actions).toHaveClass(
      'min-h-[var(--card-action-target)]',
      'min-w-[var(--card-action-target)]',
    );
    expect(actions).toHaveClass(
      '[&_button]:min-h-[var(--card-action-target)]',
    );
    // 手机卡片是三张以上依次排；第一屏能看到的张数要靠浏览器量，jsdom 没有布局，不在这里断言。
    expect(
      screen.getAllByTestId(/^order-card-/u).length,
    ).toBeGreaterThanOrEqual(3);
    // 库存行的第二行左边是仓库名，网格里不再重复「仓库」这一格。
    await user.click(
      await screen.findByRole('tab', { name: '现存量（样例）' }, WAIT),
    );
    const stockCard = await screen.findByTestId('stock-card-stock-1', {}, WAIT);
    expect(within(stockCard).getByText('原料仓（样例）')).toBeVisible();
    expect(within(stockCard).queryByText('仓库')).toBeNull();
  });

  it('窄屏筛选是底部 Sheet：可滚动、有清空与完成，条件保留', async () => {
    stubViewport(true, 420);
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '筛选' }));
    const sheet = await screen.findByTestId('filter-sheet', {}, WAIT);
    expect(sheet).toHaveAttribute('data-side', 'bottom');
    expect(
      await within(sheet).findByTestId('filter-sheet-body', {}, WAIT),
    ).toHaveClass('overflow-y-auto');
    await user.click(
      await within(sheet).findByTestId('status-chip-draft', {}, WAIT),
    );
    await waitForCount(6);
    await user.click(
      await within(sheet).findByRole('button', { name: '完成' }, WAIT),
    );
    await waitFor(
      () => expect(screen.queryByTestId('filter-sheet')).not.toBeInTheDocument(),
      WAIT,
    );
    expect(
      await screen.findByTestId('filter-badge', {}, WAIT),
    ).toHaveTextContent('1');

    await user.click(
      await screen.findByRole('button', { name: /^筛选/u }, WAIT),
    );
    const again = await screen.findByTestId('filter-sheet', {}, WAIT);
    await user.click(
      await within(again).findByRole('button', { name: '清空' }, WAIT),
    );
    await waitForCount(48);
  });

  it('窄屏进入时不抢焦点（不弹键盘）', async () => {
    stubViewport(true, 420);
    await renderPage();
    const box = await screen.findByRole('searchbox', {}, WAIT);
    expect(box).not.toHaveFocus();
  });
});

describe('R-101 打样页：现状与打样对比', () => {
  it('同一个搜索词：打样能按物料名命中，现状不能', async () => {
    stubViewport(false, 1200);
    await renderPage();
    const user = userEvent.setup();
    await search(user, '液压机');
    await waitForCount(7);
    await user.click(screen.getByText('现状'));
    expect(await screen.findByText('无结果', {}, WAIT)).toBeInTheDocument();
    await user.click(screen.getByText('打样'));
    await waitForCount(7);
  });

  it('切到现存量：20 行都有批次，按批次片段能命中', async () => {
    stubViewport(false, 1200);
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByText('现存量（样例）'));
    await waitForCount(20);
    await search(user, '1101');
    await waitForCount(2);
  });
});
