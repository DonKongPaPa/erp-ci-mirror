import {
  TestI18nProvider,
  createTestI18nRuntime,
} from '@nocobase/i18n/testing';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { Calendar } from '#components/ui/calendar';

import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';

const WAIT = { timeout: 15_000 };
const NOVEMBER = new Date(2026, 10, 1);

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

describe('application calendar', () => {
  it('renders the current month and reports the clicked day', async () => {
    const onSelect = vi.fn();
    const wrapper = await wrapperFor('en-US');
    render(
      <Calendar
        mode='single'
        defaultMonth={NOVEMBER}
        showOutsideDays={false}
        onSelect={onSelect}
      />,
      { wrapper },
    );

    // 等真正的月份caption出现再断言；只有骨架时点不到日期。
    expect(await screen.findByText('November 2026', {}, WAIT)).toBeVisible();
    const day = screen.getByText('27').closest('button');
    expect(day).not.toBeNull();
    fireEvent.click(day!);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0]?.[0]).toEqual(new Date(2026, 10, 27));
  });

  it('does not select a disabled day', async () => {
    const onSelect = vi.fn();
    const wrapper = await wrapperFor('en-US');
    render(
      <Calendar
        mode='single'
        defaultMonth={NOVEMBER}
        showOutsideDays={false}
        disabled={{
          before: new Date(2026, 10, 10),
          after: new Date(2026, 10, 20),
        }}
        onSelect={onSelect}
      />,
      { wrapper },
    );

    await screen.findByText('November 2026', {}, WAIT);
    const disabledDay = screen.getByText('5').closest('button');
    expect(disabledDay).toBeDisabled();
    const enabledDay = screen.getByText('15').closest('button');
    expect(enabledDay).toBeEnabled();

    fireEvent.click(disabledDay!);
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(enabledDay!);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('shows month and navigation text in the interface language', async () => {
    const wrapper = await wrapperFor('zh-CN');
    render(
      <Calendar mode='single' defaultMonth={NOVEMBER} onSelect={vi.fn()} />,
      { wrapper },
    );

    // 中文月份与星期的文案来自 react-day-picker 的 zhCN locale。
    expect(await screen.findByText('2026年11月', {}, WAIT)).toBeVisible();
    expect(screen.getAllByText('一').length).toBeGreaterThan(0);
    expect(
      screen.getByRole('button', { name: '前往上个月' }),
    ).toBeInTheDocument();
  });
});
