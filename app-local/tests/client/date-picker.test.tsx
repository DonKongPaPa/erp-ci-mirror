import {
  TestI18nProvider,
  createTestI18nRuntime,
} from '@nocobase/i18n/testing';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DatePicker } from '#components/date-picker';
import { normalizeDateInput } from '#components/erp/date';

import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';

const WAIT = { timeout: 15_000 };

async function wrapperFor(locale: 'en-US' | 'zh-CN') {
  const runtime = await createTestI18nRuntime({
    locale,
    application: {
      namespace: '@nocobase/app-template-default',
      resources: locale === 'zh-CN' ? zhCN : enUS,
    },
  });
  return ({ children }: { children: ReactNode }): ReactElement => (
    <TestI18nProvider runtime={runtime}>{children}</TestI18nProvider>
  );
}

/** 受控用法：日历选完回填输入框，跟页面里接到表单上的方式一样。 */
function Controlled({
  initial = '',
  onChange,
  ...props
}: {
  readonly initial?: string;
  readonly onChange: (value: string) => void;
  readonly label?: string;
  readonly min?: string;
  readonly max?: string;
}): ReactElement {
  const [value, setValue] = useState(initial);
  return (
    <DatePicker
      {...props}
      value={value}
      onChange={(next) => {
        onChange(next);
        setValue(next);
      }}
    />
  );
}

describe('application date picker', () => {
  it('reports a typed valid date and flags an invalid one on blur', async () => {
    const onChange = vi.fn();
    const wrapper = await wrapperFor('en-US');
    const user = userEvent.setup();
    render(<DatePicker label='Delivery date' value='' onChange={onChange} />, {
      wrapper,
    });

    const input = await screen.findByLabelText(/Delivery date/u, {}, WAIT);
    expect(input).toHaveAttribute('type', 'text');
    expect(input).toHaveAttribute('placeholder', enUS.datePicker.placeholder);

    await user.type(input, '2026-12-01');
    expect(onChange).toHaveBeenCalledWith('2026-12-01');

    await user.clear(input);
    await user.type(input, '2026-02-30');
    await user.tab();
    expect(await screen.findByRole('alert', {}, WAIT)).toHaveTextContent(
      enUS.datePicker.invalid,
    );
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(onChange).not.toHaveBeenCalledWith('2026-02-30');
  });

  it('picks a day from the popover calendar and fills the input', async () => {
    const onChange = vi.fn();
    const wrapper = await wrapperFor('en-US');
    const user = userEvent.setup();
    render(
      <Controlled initial='2026-11-01' onChange={onChange} label='Delivery date' />,
      { wrapper },
    );

    await screen.findByLabelText(/Delivery date/u, {}, WAIT);
    await user.click(
      screen.getByRole('button', { name: enUS.datePicker.openCalendar }),
    );
    const grid = await screen.findByRole('grid', {}, WAIT);
    const day = grid.querySelector('button[data-day="11/15/2026"]');
    expect(day).not.toBeNull();
    await user.click(day!);

    expect(onChange).toHaveBeenCalledWith('2026-11-15');
    expect(await screen.findByLabelText(/Delivery date/u, {}, WAIT)).toHaveValue(
      '2026-11-15',
    );
  });

  it('clears the value from the calendar footer', async () => {
    const onChange = vi.fn();
    const wrapper = await wrapperFor('en-US');
    const user = userEvent.setup();
    render(
      <Controlled initial='2026-11-01' onChange={onChange} label='Delivery date' />,
      { wrapper },
    );

    await screen.findByLabelText(/Delivery date/u, {}, WAIT);
    await user.click(
      screen.getByRole('button', { name: enUS.datePicker.openCalendar }),
    );
    const clear = await screen.findByRole(
      'button',
      { name: enUS.datePicker.clear },
      WAIT,
    );
    await user.click(clear);
    expect(onChange).toHaveBeenCalledWith('');
    expect(await screen.findByLabelText(/Delivery date/u, {}, WAIT)).toHaveValue('');
  });

  it('keeps days outside min/max unselectable', async () => {
    const onChange = vi.fn();
    const wrapper = await wrapperFor('en-US');
    const user = userEvent.setup();
    render(
      <Controlled
        initial='2026-11-15'
        onChange={onChange}
        label='Delivery date'
        min='2026-11-10'
        max='2026-11-20'
      />,
      { wrapper },
    );

    await screen.findByLabelText(/Delivery date/u, {}, WAIT);
    await user.click(
      screen.getByRole('button', { name: enUS.datePicker.openCalendar }),
    );
    const grid = await screen.findByRole('grid', {}, WAIT);
    const tooEarly = grid.querySelector('button[data-day="11/5/2026"]');
    const tooLate = grid.querySelector('button[data-day="11/25/2026"]');
    expect(tooEarly).toBeDisabled();
    expect(tooLate).toBeDisabled();
    expect(grid.querySelector('button[data-day="11/15/2026"]')).toBeEnabled();

    await user.click(tooEarly!);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('is reachable by Tab and commits with Enter', async () => {
    const onChange = vi.fn();
    const wrapper = await wrapperFor('en-US');
    const user = userEvent.setup();
    render(<DatePicker label='Delivery date' value='' onChange={onChange} />, {
      wrapper,
    });

    const input = await screen.findByLabelText(/Delivery date/u, {}, WAIT);
    await user.tab();
    expect(input).toHaveFocus();
    await user.keyboard('2026-12-25{Enter}');
    expect(onChange).toHaveBeenCalledWith('2026-12-25');
  });

  it('labels the calendar in Chinese when the interface language is Chinese', async () => {
    const wrapper = await wrapperFor('zh-CN');
    const user = userEvent.setup();
    render(
      <Controlled initial='2026-11-01' onChange={vi.fn()} label='交付日期' />,
      { wrapper },
    );

    await screen.findByLabelText('交付日期', {}, WAIT);
    await user.click(
      screen.getByRole('button', { name: zhCN.datePicker.openCalendar }),
    );
    expect(await screen.findByText('2026年11月', {}, WAIT)).toBeVisible();
    expect(
      await screen.findByRole('button', { name: zhCN.datePicker.today }, WAIT),
    ).toBeVisible();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** 钉住视口宽度，验证窄屏时日历采用的对齐方式。 */
  function stubViewport(narrow: boolean): void {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: narrow && query === '(max-width: 767px)',
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }));
  }

  async function openAndGetContent(): Promise<HTMLElement> {
    await userEvent.setup().click(
      screen.getByRole('button', { name: enUS.datePicker.openCalendar }),
    );
    // 等真正的日历网格出现，再断言浮层；只有按钮被点下去时页面里还没有弹层。
    await screen.findByRole('grid', {}, WAIT);
    await waitFor(
      () =>
        expect(
          document.querySelector('[data-slot="popover-content"]'),
        ).not.toBeNull(),
      WAIT,
    );
    return document.querySelector(
      '[data-slot="popover-content"]',
    ) as HTMLElement;
  }

  it('mounts the calendar popup in a portal outside the picker with collision attributes', async () => {
    const wrapper = await wrapperFor('en-US');
    render(<DatePicker label='Delivery date' value='' onChange={vi.fn()} />, {
      wrapper,
    });
    await screen.findByLabelText(/Delivery date/u, {}, WAIT);
    expect(document.querySelector('[data-slot="popover-content"]')).toBeNull();

    const content = await openAndGetContent();
    // 传送门挂在 body 上，不跟输入框同一个容器：缩放时不会被输入组的裁剪框约束。
    expect(content.closest('[data-slot="input-group"]')).toBeNull();
    expect(content.parentElement?.parentElement?.parentElement).toBe(document.body);
    expect(content.parentElement?.parentElement).toHaveAttribute(
      'data-base-ui-portal',
    );
    // Base UI 在碰撞计算后把实际的 side/align 写到浮层上，供样式与断言读取。
    expect(content).toHaveAttribute('data-side');
    expect(content).toHaveAttribute('data-align');
    // 与 Combobox/Select 一样用可用空间夹住浮层，越界时先收缩再平移，不撑宽文档。
    expect(content.className).toContain('max-w-(--available-width)');
    expect(content.className).toContain('max-h-(--available-height)');
  });

  it('aligns the calendar to the trigger end on a narrow viewport and start on a wide one', async () => {
    stubViewport(true);
    const narrowWrapper = await wrapperFor('en-US');
    const { unmount } = render(
      <DatePicker label='Delivery date' value='' onChange={vi.fn()} />,
      { wrapper: narrowWrapper },
    );
    await screen.findByLabelText(/Delivery date/u, {}, WAIT);
    expect(await openAndGetContent()).toHaveAttribute('data-align', 'end');
    unmount();

    stubViewport(false);
    const wideWrapper = await wrapperFor('en-US');
    render(<DatePicker label='Delivery date' value='' onChange={vi.fn()} />, {
      wrapper: wideWrapper,
    });
    await screen.findByLabelText(/Delivery date/u, {}, WAIT);
    expect(await openAndGetContent()).toHaveAttribute('data-align', 'start');
  });
});

describe('hand-typed date normalization (D-101)', () => {
  it('normalizes loose shapes with any of the three separators into padded YYYY-MM-DD', () => {
    expect(normalizeDateInput('2026-1-5')).toBe('2026-01-05');
    expect(normalizeDateInput('2026/1/5')).toBe('2026-01-05');
    expect(normalizeDateInput('2026.1.5')).toBe('2026-01-05');
    expect(normalizeDateInput('2026-11-20')).toBe('2026-11-20');
    expect(normalizeDateInput('  2026/12/3  ')).toBe('2026-12-03');
  });

  it('rejects impossible dates, other shapes and the empty string', () => {
    expect(normalizeDateInput('2026-02-30')).toBeUndefined();
    expect(normalizeDateInput('2026-13-01')).toBeUndefined();
    expect(normalizeDateInput('')).toBeUndefined();
    expect(normalizeDateInput('20261120')).toBeUndefined();
    expect(normalizeDateInput('26-1-5')).toBeUndefined();
    expect(normalizeDateInput('2026-1-5-')).toBeUndefined();
    expect(normalizeDateInput('2026-1/5')).toBeUndefined();
  });

  it('commits the padded value when a loose date is committed and flags impossible ones', async () => {
    const onChange = vi.fn();
    const wrapper = await wrapperFor('en-US');
    const user = userEvent.setup();
    render(<Controlled initial='' onChange={onChange} label='Delivery date' />, {
      wrapper,
    });

    const input = await screen.findByLabelText(/Delivery date/u, {}, WAIT);
    await user.type(input, '2026/1/5');
    await user.tab();
    expect(onChange).toHaveBeenCalledWith('2026-01-05');
    expect(await screen.findByLabelText(/Delivery date/u, {}, WAIT)).toHaveValue(
      '2026-01-05',
    );

    await user.clear(input);
    await user.type(input, '2026.2.30');
    await user.tab();
    expect(await screen.findByRole('alert', {}, WAIT)).toHaveTextContent(
      enUS.datePicker.invalid,
    );
    expect(onChange).not.toHaveBeenCalledWith('2026-02-30');
  });
});
