import {
  TestI18nProvider,
  createTestI18nRuntime,
} from '@nocobase/i18n/testing';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { TimeField, normalizeTimeInput } from '#components/ui/time-field';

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

/** 受控用法：选完回填输入框，跟页面里接到表单上的方式一样。 */
function Controlled({
  initial = '',
  onChange,
  ...props
}: {
  readonly initial?: string;
  readonly onChange: (value: string) => void;
  readonly label?: string;
}): ReactElement {
  const [value, setValue] = useState(initial);
  return (
    <TimeField
      {...props}
      value={value}
      onChange={(next) => {
        onChange(next);
        setValue(next);
      }}
    />
  );
}

describe('time field (D-103)', () => {
  it('normalizes hand-typed times into HH:MM and rejects impossible ones', () => {
    expect(normalizeTimeInput('9:5')).toBe('09:05');
    expect(normalizeTimeInput('9:05')).toBe('09:05');
    expect(normalizeTimeInput('09:5')).toBe('09:05');
    expect(normalizeTimeInput('23:59')).toBe('23:59');
    expect(normalizeTimeInput(' 8:00 ')).toBe('08:00');
    expect(normalizeTimeInput('24:00')).toBeUndefined();
    expect(normalizeTimeInput('09:60')).toBeUndefined();
    expect(normalizeTimeInput('9')).toBeUndefined();
    expect(normalizeTimeInput('09:05pm')).toBeUndefined();
    expect(normalizeTimeInput('')).toBeUndefined();
  });

  it('commits a hand-typed time on blur and flags an impossible one', async () => {
    const onChange = vi.fn();
    const wrapper = await wrapperFor('en-US');
    const user = userEvent.setup();
    render(<TimeField label='Start time' value='' onChange={onChange} />, {
      wrapper,
    });

    const input = await screen.findByLabelText(/Start time/u, {}, WAIT);
    expect(input).toHaveAttribute('placeholder', enUS.timePicker.placeholder);

    await user.type(input, '9:5');
    await user.tab();
    expect(onChange).toHaveBeenCalledWith('09:05');
    expect(await screen.findByLabelText(/Start time/u, {}, WAIT)).toHaveValue(
      '09:05',
    );

    await user.clear(input);
    await user.type(input, '25:00');
    await user.tab();
    expect(await screen.findByRole('alert', {}, WAIT)).toHaveTextContent(
      enUS.timePicker.invalid,
    );
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(onChange).not.toHaveBeenCalledWith('25:00');
  });

  it('is reachable by Tab and commits with Enter', async () => {
    const onChange = vi.fn();
    const wrapper = await wrapperFor('en-US');
    const user = userEvent.setup();
    render(<TimeField label='Start time' value='' onChange={onChange} />, {
      wrapper,
    });

    const input = await screen.findByLabelText(/Start time/u, {}, WAIT);
    await user.tab();
    expect(input).toHaveFocus();
    await user.keyboard('23:45{Enter}');
    expect(onChange).toHaveBeenCalledWith('23:45');
  });

  it('picks hour and minute from the two columns of the popup', async () => {
    const onChange = vi.fn();
    const wrapper = await wrapperFor('en-US');
    const user = userEvent.setup();
    render(<Controlled initial='' onChange={onChange} label='Start time' />, {
      wrapper,
    });

    await screen.findByLabelText(/Start time/u, {}, WAIT);
    await user.click(
      screen.getByRole('button', { name: enUS.timePicker.openPicker }),
    );
    const hourList = await screen.findByRole(
      'listbox',
      { name: enUS.timePicker.hours },
      WAIT,
    );
    const minuteList = screen.getByRole('listbox', {
      name: enUS.timePicker.minutes,
    });
    await user.click(within(hourList).getByRole('option', { name: '09' }));
    expect(onChange).toHaveBeenCalledWith('09:00');
    await user.click(within(minuteList).getByRole('option', { name: '05' }));
    expect(onChange).toHaveBeenCalledWith('09:05');
    expect(await screen.findByLabelText(/Start time/u, {}, WAIT)).toHaveValue(
      '09:05',
    );
  });

  it('highlights the selected hour and minute for the current value', async () => {
    const wrapper = await wrapperFor('en-US');
    const user = userEvent.setup();
    render(
      <Controlled initial='09:05' onChange={vi.fn()} label='Start time' />,
      { wrapper },
    );

    await screen.findByLabelText(/Start time/u, {}, WAIT);
    await user.click(
      screen.getByRole('button', { name: enUS.timePicker.openPicker }),
    );
    const hourList = await screen.findByRole(
      'listbox',
      { name: enUS.timePicker.hours },
      WAIT,
    );
    const minuteList = screen.getByRole('listbox', {
      name: enUS.timePicker.minutes,
    });
    expect(hourList.querySelector('[aria-selected="true"]')).toHaveTextContent(
      '09',
    );
    expect(
      minuteList.querySelector('[aria-selected="true"]'),
    ).toHaveTextContent('05');
  });

  it('sets the current time and clears from the popup footer', async () => {
    const onChange = vi.fn();
    const wrapper = await wrapperFor('en-US');
    const user = userEvent.setup();
    render(<Controlled initial='08:00' onChange={onChange} label='Start time' />, {
      wrapper,
    });

    await screen.findByLabelText(/Start time/u, {}, WAIT);
    await user.click(
      screen.getByRole('button', { name: enUS.timePicker.openPicker }),
    );
    await user.click(
      await screen.findByRole('button', { name: enUS.timePicker.now }, WAIT),
    );
    expect(onChange).toHaveBeenCalledWith(
      expect.stringMatching(/^([01]\d|2[0-3]):[0-5]\d$/u),
    );

    await user.click(
      screen.getByRole('button', { name: enUS.timePicker.clear }),
    );
    expect(onChange).toHaveBeenCalledWith('');
    await waitFor(
      () =>
        expect(
          screen.queryByRole('listbox', { name: enUS.timePicker.hours }),
        ).toBeNull(),
      WAIT,
    );
  });

  it('labels the columns in Chinese when the interface language is Chinese', async () => {
    const wrapper = await wrapperFor('zh-CN');
    const user = userEvent.setup();
    render(<Controlled initial='08:00' onChange={vi.fn()} label='上班时间' />, {
      wrapper,
    });

    await screen.findByLabelText('上班时间', {}, WAIT);
    await user.click(
      screen.getByRole('button', { name: zhCN.timePicker.openPicker }),
    );
    expect(
      await screen.findByRole('listbox', { name: zhCN.timePicker.hours }, WAIT),
    ).toBeVisible();
    expect(
      screen.getByRole('listbox', { name: zhCN.timePicker.minutes }),
    ).toBeVisible();
  });
});
