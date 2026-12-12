import { renderWithApp } from '@nocobase/app-testing/client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import PriceComparePage from '../../client/extensions/dev-design-samples/price-compare.js';
import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';

const namespace = '@nocobase/price-compare-picker-test';
const namespaces = {
  [namespace]: {
    'en-US': async () => ({ default: enUS }),
    'zh-CN': async () => ({ default: zhCN }),
  },
};

const WAIT = { timeout: 15_000 };
const ITEM_PICKER = '物料选择';
const SEARCH_INPUT = '搜索物料编码或名称';
const STEEL = 'R015-RM-001 冷轧钢板 张';
const SENSOR = 'R015-EL-002 接近传感器 只';
const BOLT = 'R015-HY-006 六角螺栓 M8×20 个';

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

/** Combobox 的选项列表：限定在列表里断言，避免把触发器上已选中的文字算作候选项。 */
function comboList(): HTMLElement {
  const list = document.querySelector('[data-slot="combobox-list"]');
  if (!(list instanceof HTMLElement))
    throw new Error('combobox list not rendered');
  return list;
}

type User = ReturnType<typeof userEvent.setup>;

async function chooseItem(user: User, label: string): Promise<void> {
  await user.click(
    await screen.findByRole('combobox', { name: ITEM_PICKER }, WAIT),
  );
  await user.click(await screen.findByText(label, {}, WAIT));
}

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('R-015 比价打样页：物料改为可搜索下拉', () => {
  it('物料选择不再是横排页签：没有 tablist，页头是带当前物料的可搜索下拉', async () => {
    stubViewport(false, 1440);
    await renderPage();
    const section = await screen.findByTestId('established-section', {}, WAIT);
    await within(section).findByRole('table', {}, WAIT);

    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    const picker = await screen.findByRole(
      'combobox',
      { name: ITEM_PICKER },
      WAIT,
    );
    expect(picker).toBeVisible();
    expect(picker).toHaveTextContent(STEEL);
    expect(screen.getByTestId('pc-item-picker')).toContainElement(picker);
  });

  it('输入物料名的一部分能筛出对应项', async () => {
    stubViewport(false, 1440);
    await renderPage();
    await establishedTable();
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole('combobox', { name: ITEM_PICKER }, WAIT),
    );
    const search = await screen.findByPlaceholderText(SEARCH_INPUT, {}, WAIT);
    await waitFor(() => expect(comboList()).toBeInTheDocument(), WAIT);
    expect(within(comboList()).getByText(SENSOR)).toBeInTheDocument();

    await user.type(search, '接近');
    await waitFor(
      () =>
        expect(within(comboList()).queryByText(STEEL)).not.toBeInTheDocument(),
      WAIT,
    );
    expect(within(comboList()).getByText(SENSOR)).toBeInTheDocument();
  });

  it('选中 A 后比价表是 A 的供应商，再选 B 换成 B 的', async () => {
    stubViewport(false, 1440);
    await renderPage();
    const user = userEvent.setup();
    let established = await establishedTable();
    await waitFor(
      () => expect(within(established).getByText('¥ 12.30')).toBeVisible(),
      WAIT,
    );

    await chooseItem(user, SENSOR);
    expect(
      await screen.findByTestId('item-context', {}, WAIT),
    ).toHaveTextContent('R015-EL-002');
    established = await establishedTable();
    await waitFor(
      () => expect(within(established).getByText('¥ 38.20')).toBeVisible(),
      WAIT,
    );
    expect(within(established).queryByText('¥ 12.30')).not.toBeInTheDocument();

    await chooseItem(user, BOLT);
    expect(
      await screen.findByTestId('item-context', {}, WAIT),
    ).toHaveTextContent('六角螺栓 M8×20');
    established = await establishedTable();
    await waitFor(
      () => expect(within(established).getByText('¥ 0.86')).toBeVisible(),
      WAIT,
    );
    expect(within(established).queryByText('¥ 38.20')).not.toBeInTheDocument();
  });

  it('选中后 URL 带 item，刷新（带该参数重新进入）后仍停在该物料', async () => {
    stubViewport(false, 1440);
    const rendered = await renderPage();
    const user = userEvent.setup();
    await establishedTable();

    await chooseItem(user, SENSOR);
    await waitFor(
      () => expect(searchOf().get('item')).toBe('line-sensor'),
      WAIT,
    );

    rendered.unmount();
    await renderPage('/dev/design-samples/price-compare?item=line-sensor');
    expect(
      await screen.findByTestId('item-context', {}, WAIT),
    ).toHaveTextContent('接近传感器');
    const established = await establishedTable();
    await waitFor(
      () => expect(within(established).getByText('¥ 38.20')).toBeVisible(),
      WAIT,
    );
  });

  it('底架（汇总与比价区）结构与文案不变', async () => {
    stubViewport(false, 1440);
    await renderPage();
    const section = await screen.findByTestId('established-section', {}, WAIT);
    await within(section).findByRole('table', {}, WAIT);

    const summary = screen.getByTestId('bom-summary');
    expect(summary).toHaveTextContent('物料行数');
    expect(summary).toHaveTextContent('未比价行数');
    expect(summary).toHaveTextContent('预计节省');
    expect(screen.getByTestId('summary-savings')).toHaveTextContent('¥ 0.00');

    const context = screen.getByTestId('item-context');
    expect(context).toHaveTextContent('R015-RM-001');
    expect(context).toHaveTextContent('冷轧钢板');
    expect(context).toHaveTextContent('1.0mm');

    expect(screen.getByTestId('established-section')).toHaveTextContent(
      '老供应商（样本充足）',
    );
    expect(screen.getByTestId('new-section')).toHaveTextContent(
      '新供应商（样本不足）',
    );
    expect(screen.getByTestId('apply-bar')).toHaveTextContent(
      '从行末菜单选一家供应商，再应用到 BOM 行。',
    );
  });
});
