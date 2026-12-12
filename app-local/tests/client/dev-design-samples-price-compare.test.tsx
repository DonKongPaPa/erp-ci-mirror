import { renderWithApp } from '@nocobase/app-testing/client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import PriceComparePage from '../../client/extensions/dev-design-samples/price-compare.js';
import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';

const namespace = '@nocobase/price-compare-test';
const namespaces = {
  [namespace]: {
    'en-US': async () => ({ default: enUS }),
    'zh-CN': async () => ({ default: zhCN }),
  },
};

const WAIT = { timeout: 15_000 };

/** jsdom 没有布局：matchMedia 与容器宽度都按用例给的值回答。 */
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

async function renderPage(route = '/dev/design-samples/price-compare') {
  return renderWithApp(
    <>
      <PriceComparePage />
      <LocationProbe />
    </>,
    { namespace, namespaces, locale: 'zh-CN', route },
  );
}

function searchOf(): URLSearchParams {
  const location = screen.getByTestId('location').textContent ?? '';
  return new URLSearchParams(location.split('?')[1] ?? '');
}

async function establishedTable(): Promise<HTMLElement> {
  const section = await screen.findByTestId('established-section', {}, WAIT);
  return await within(section).findByRole('table', {}, WAIT);
}

async function newTable(): Promise<HTMLElement> {
  const section = await screen.findByTestId('new-section', {}, WAIT);
  return await within(section).findByRole('table', {}, WAIT);
}

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('R-015 比价打样页：比价表与新供应商分段', () => {
  it('桌面渲染老供应商表与新供应商段，价格、批次表现与建议都在', async () => {
    stubViewport(false, 1440);
    await renderPage();

    const established = await establishedTable();
    await waitFor(() => expect(established).toBeVisible(), WAIT);
    expect(within(established).getByText('样例甲')).toBeVisible();
    expect(within(established).getByText('样例乙')).toBeVisible();
    expect(within(established).getByText('样例丙')).toBeVisible();
    expect(within(established).queryByText('样例丁')).toBeNull();
    const performance = within(established).getByTestId(
      'batch-performance-sup-pc-a',
    );
    expect(performance).toHaveTextContent('合格率 100%');
    expect(performance).toHaveTextContent('准时率 90%');
    expect(performance).toHaveTextContent('累计 10 批');
    expect(within(established).getByText('¥ 12.30')).toBeVisible();
    expect(within(established).getByText('至 2026-12-31')).toBeVisible();

    const fresh = await newTable();
    await waitFor(() => expect(fresh).toBeVisible(), WAIT);
    expect(within(fresh).getByText('样例丁')).toBeVisible();
    expect(within(fresh).getByText('样例戊')).toBeVisible();
    expect(within(fresh).queryByText('样例甲')).toBeNull();
    expect(
      within(screen.getByTestId('new-section')).getAllByTestId(
        'new-supplier-badge',
      ),
    ).toHaveLength(2);

    expect(screen.getByTestId('weight-pending')).toHaveTextContent('权重待定');
    expect(screen.getByTestId('bom-summary')).toHaveTextContent('物料行数');
    expect(screen.getByTestId('bom-summary')).toHaveTextContent('未比价行数');
    expect(screen.getByTestId('summary-savings')).toHaveTextContent('¥ 0.00');
  });

  it('按价格 / 按综合表现切换排序，写进 URL 且不混入新供应商', async () => {
    stubViewport(false, 1440);
    await renderPage();
    const user = userEvent.setup();
    let established = await establishedTable();
    await waitFor(() => expect(established).toBeVisible(), WAIT);
    expect(within(established).getAllByRole('row')[1]).toHaveTextContent(
      '样例丙',
    );

    await user.click(screen.getByText('按综合表现'));
    await waitFor(
      () => expect(searchOf().get('sort')).toBe('performance'),
      WAIT,
    );
    established = await establishedTable();
    await waitFor(() => expect(established).toBeVisible(), WAIT);
    expect(within(established).getAllByRole('row')[1]).toHaveTextContent(
      '样例甲',
    );
    expect(
      within(screen.getByTestId('new-section')).getAllByRole('row')[1],
    ).toHaveTextContent('样例丁');

    await user.click(screen.getByText('按价格'));
    await waitFor(() => expect(searchOf().get('sort')).toBeNull(), WAIT);
    established = await establishedTable();
    await waitFor(() => expect(established).toBeVisible(), WAIT);
    expect(within(established).getAllByRole('row')[1]).toHaveTextContent(
      '样例丙',
    );
  });

  it('切到没有报价的 BOM 行显示空态，未比价行数仍计入汇总', async () => {
    stubViewport(false, 1440);
    await renderPage();
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('combobox', { name: '物料选择' }, WAIT),
    );
    await user.click(
      await screen.findByText('R015-PK-010 包装箱 个', {}, WAIT),
    );
    await waitFor(
      () => expect(searchOf().get('item')).toBe('line-package'),
      WAIT,
    );
    expect(
      await screen.findByText('这行还没有供应商报价', {}, WAIT),
    ).toBeVisible();
    expect(screen.queryByTestId('established-section')).not.toBeInTheDocument();
    expect(screen.getByTestId('summary-savings')).toHaveTextContent('¥ 0.00');
  });
});

describe('R-015 比价打样页：批次明细与应用演示', () => {
  it('点供应商打开批次明细：日期、单号、数量、单价、检验结论、偏差与来源单据', async () => {
    stubViewport(false, 1440);
    await renderPage();
    const user = userEvent.setup();
    const established = await establishedTable();
    await waitFor(() => expect(established).toBeVisible(), WAIT);
    await user.click(
      within(established).getByRole('button', { name: '样例甲' }),
    );

    const dialog = await screen.findByTestId('batch-dialog', {}, WAIT);
    expect(within(dialog).getByText('样例甲 · 批次明细')).toBeVisible();
    expect(within(dialog).getByText('PC-2026-4100-10')).toBeVisible();
    expect(within(dialog).getByText('2026-11-25')).toBeVisible();
    expect(within(dialog).getByText('CG-2026-4109')).toBeVisible();
    expect(within(dialog).getAllByText('合格').length).toBeGreaterThan(0);
    expect(within(dialog).getAllByText('准时').length).toBeGreaterThan(0);
    expect(within(dialog).getByText('晚 2 天')).toBeVisible();

    await user.click(
      within(dialog).getByRole('button', {
        name: '查看来源单据 RK-2026-8109',
      }),
    );
    expect(
      await within(dialog).findByTestId('source-doc-note', {}, WAIT),
    ).toHaveTextContent('演示：来源单据不跳转。');

    await user.click(within(dialog).getByRole('button', { name: '关闭' }));
    await waitFor(
      () =>
        expect(screen.queryByTestId('batch-dialog')).not.toBeInTheDocument(),
      WAIT,
    );
  });

  it('选一家 → 应用到 BOM 行：显示成本变化、汇总节省；不发请求', async () => {
    stubViewport(false, 1440);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await renderPage();
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole('button', { name: '样例甲 的操作' }, WAIT),
    );
    await user.click(
      await screen.findByRole('menuitem', { name: '选这家' }, WAIT),
    );

    const bar = await screen.findByTestId('apply-bar', {}, WAIT);
    expect(bar).toHaveTextContent('已选：样例甲');
    expect(bar).toHaveTextContent('该行成本 ¥ 1,500.00 → ¥ 1,476.00');
    expect(within(bar).getByTestId('savings-preview')).toHaveTextContent(
      '节省 ¥ 24.00',
    );

    await user.click(
      within(bar).getByRole('button', { name: '应用到 BOM 行' }),
    );
    expect(
      await screen.findByTestId('applied-note', {}, WAIT),
    ).toHaveTextContent('已模拟应用到 BOM 行：样例甲（演示，不写入）');
    expect(screen.getByTestId('summary-savings')).toHaveTextContent('¥ 24.00');
    expect(fetchMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '撤销应用' }));
    await waitFor(
      () =>
        expect(screen.getByTestId('summary-savings')).toHaveTextContent(
          '¥ 0.00',
        ),
      WAIT,
    );
  });
});

describe('R-015 比价打样页：手机卡片、选择器与 AI 演示', () => {
  it('375 手机：表格转两列卡片，第一行供应商名 + 标识，第二行价格 + 批次表现', async () => {
    stubViewport(true, 375);
    await renderPage();

    const card = await screen.findByTestId('supplier-card-sup-pc-a', {}, WAIT);
    expect(card).toHaveTextContent('样例甲');
    expect(within(card).getByTestId('supplier-card-grid')).toHaveClass(
      'grid-cols-2',
    );
    expect(card).toHaveTextContent('¥ 12.30');
    expect(card).toHaveTextContent('合格 100% · 准时 90% · 10 批');

    const freshCard = await screen.findByTestId(
      'supplier-card-sup-pc-d',
      {},
      WAIT,
    );
    expect(
      within(freshCard).getAllByTestId('new-supplier-badge').length,
    ).toBeGreaterThan(0);

    expect(screen.queryByTestId('ai-dock')).not.toBeInTheDocument();
    expect(screen.getByTestId('ai-open')).toBeInTheDocument();
    expect(
      screen.getAllByTestId('supplier-card-grid').length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('供应商选择器多选后落到 chip 与 URL，表格只留所选供应商', async () => {
    stubViewport(false, 1440);
    await renderPage();
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', { name: '供应商' }, WAIT),
    );
    const dialog = await screen.findByTestId(
      'pc-supplier-filter-dialog',
      {},
      WAIT,
    );
    await user.click(
      within(dialog).getByTestId('pc-supplier-filter-option-sup-pc-a'),
    );
    await user.click(
      within(dialog).getByTestId('pc-supplier-filter-option-sup-pc-b'),
    );
    await user.click(within(dialog).getByRole('button', { name: '确定' }));

    await waitFor(
      () => expect(searchOf().get('suppliers')).toBe('sup-pc-a,sup-pc-b'),
      WAIT,
    );
    const chips = await screen.findByTestId('active-filter-chips', {}, WAIT);
    expect(within(chips).getByText('供应商：2 家')).toBeVisible();
    const established = await establishedTable();
    await waitFor(() => expect(established).toBeVisible(), WAIT);
    expect(within(established).getByText('样例甲')).toBeVisible();
    expect(within(established).getByText('样例乙')).toBeVisible();
    expect(within(established).queryByText('样例丙')).toBeNull();
    expect(
      await within(screen.getByTestId('new-section')).findByText(
        '当前筛选没有新供应商',
        {},
        WAIT,
      ),
    ).toBeVisible();
  });

  it('AI 示例问题给假回答与条件草案；应用为筛选写 URL、出 chip，不发请求', async () => {
    stubViewport(false, 1440);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await renderPage();
    const user = userEvent.setup();

    const dock = await screen.findByTestId('ai-dock', {}, WAIT);
    await user.click(within(dock).getByLabelText('问任何事…'));
    const suggestions = await screen.findByTestId('ai-suggestions', {}, WAIT);
    await user.click(
      within(suggestions).getByRole('button', {
        name: '这颗料哪家最便宜且合格率 100%？',
      }),
    );

    const panel = await screen.findByTestId('ai-panel', {}, WAIT);
    expect(panel).toHaveAttribute('data-mode', 'docked');
    expect(
      await within(panel).findByText(
        /合格率 100% 的有 样例戊、样例丁、样例乙、样例甲/u,
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(
      within(panel).getByText(/老供应商里 样例乙 当前报价最低/u),
    ).toBeVisible();
    const draft = await within(panel).findByTestId('ai-draft', {}, WAIT);
    expect(within(draft).getByText('合格率 100%')).toBeVisible();
    await user.click(within(draft).getByTestId('ai-apply'));

    await waitFor(() => expect(searchOf().get('quality')).toBe('100'), WAIT);
    const chips = await screen.findByTestId('active-filter-chips', {}, WAIT);
    expect(within(chips).getByText('合格率 100%')).toBeVisible();
    const established = await establishedTable();
    await waitFor(() => expect(established).toBeVisible(), WAIT);
    expect(within(established).getByText('样例甲')).toBeVisible();
    expect(within(established).getByText('样例乙')).toBeVisible();
    expect(within(established).queryByText('样例丙')).toBeNull();
    const fresh = await newTable();
    await waitFor(() => expect(fresh).toBeVisible(), WAIT);
    expect(within(fresh).getByText('样例丁')).toBeVisible();
    expect(within(fresh).getByText('样例戊')).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
