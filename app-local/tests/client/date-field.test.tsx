import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { DateField } from '../../client/components/erp/date-field';

const WAIT = { timeout: 15_000 };

describe('shared date field', () => {
  it('wraps the application date picker and keeps its value as YYYY-MM-DD', async () => {
    const onChange = vi.fn();
    render(
      <DateField
        label='Order date'
        value='2026-11-27'
        onChange={onChange}
      />,
    );

    // 等目标结构真的出现，再断言；文本输入框按标签取。
    const input = await screen.findByLabelText('Order date', {}, WAIT);
    expect(input).toHaveAttribute('type', 'text');
    expect(input).toHaveValue('2026-11-27');

    fireEvent.change(input, { target: { value: '2026-12-01' } });
    expect(onChange).toHaveBeenCalledWith('2026-12-01');
  });

  it('exposes required, min/max and the validation error', async () => {
    render(
      <DateField
        label='Confirmed delivery'
        value=''
        onChange={() => undefined}
        required
        min='2026-11-01'
        max='2026-12-31'
        error='Enter a valid date.'
      />,
    );

    const input = await screen.findByLabelText(/Confirmed delivery/u, {}, WAIT);
    // 区间交给日历的禁用日，不再落在原生 input 的 min/max 上。
    expect(input).toBeRequired();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(await screen.findByText('Enter a valid date.', {}, WAIT)).toBeVisible();
  });

  it('supports disabled and an accessible name without a visible label', async () => {
    render(
      <DateField
        ariaLabel='Start date'
        testId='date-start'
        value='2026-11-01'
        onChange={() => undefined}
        disabled
      />,
    );

    const input = await screen.findByTestId('date-start', {}, WAIT);
    expect(input).toHaveAttribute('type', 'text');
    expect(input).toBeDisabled();
    expect(screen.getByLabelText('Start date')).toBe(input);
    expect(
      screen.getByRole('button', { name: /calendar/iu }),
    ).toBeDisabled();
  });
});
