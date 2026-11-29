import {
  TestI18nProvider,
  createTestI18nRuntime,
} from '@nocobase/i18n/testing';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { DatePicker } from '#components/date-picker';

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
});
