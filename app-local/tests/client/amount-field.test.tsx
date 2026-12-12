import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import {
  AmountField,
  type AmountFieldProps,
} from '../../client/components/erp/amount-field';

function Host({
  initial = '',
  ...props
}: Partial<AmountFieldProps> & { readonly initial?: string }) {
  const [value, setValue] = useState(initial);
  return <AmountField label='Amount' value={value} onChange={setValue} {...props} />;
}

function SpyHost({
  initial = '',
  onChange,
  ...props
}: Partial<AmountFieldProps> & {
  readonly initial?: string;
  readonly onChange: (value: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <AmountField
      label='Amount'
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange(next);
      }}
      {...props}
    />
  );
}

const field = () => screen.getByRole('textbox', { name: 'Amount' });

describe('AmountField', () => {
  it('shows the currency symbol outside the input value', () => {
    render(<AmountField label='Amount' value='12.5' onChange={() => undefined} />);
    expect(screen.getByText('¥')).toBeVisible();
    expect(field()).toHaveValue('12.50');
  });

  it('lets the caller change the currency symbol', () => {
    render(
      <AmountField
        label='Amount'
        value='12.5'
        onChange={() => undefined}
        currency='US$'
      />,
    );
    expect(screen.getByText('US$')).toBeVisible();
  });

  it('formats thousands and two decimals when not focused', () => {
    render(<Host initial='1234567.5' />);
    expect(field()).toHaveValue('1,234,567.50');
    expect(field()).toHaveAttribute('inputmode', 'decimal');
  });

  it('edits the raw value on focus and normalizes to two decimals on blur', () => {
    const onChange = vi.fn();
    render(<SpyHost initial='1234.5' onChange={onChange} />);
    expect(field()).toHaveValue('1,234.50');
    fireEvent.focus(field());
    expect(field()).toHaveValue('1234.5');
    fireEvent.change(field(), { target: { value: '2000' } });
    expect(onChange).toHaveBeenLastCalledWith('2000');
    fireEvent.blur(field());
    expect(onChange).toHaveBeenLastCalledWith('2000.00');
    expect(field()).toHaveValue('2,000.00');
  });

  it('keeps four decimals when the caller asks for price precision', () => {
    const onChange = vi.fn();
    render(
      <AmountField
        label='Amount'
        value=''
        onChange={onChange}
        min={0}
        precision={4}
      />,
    );
    fireEvent.change(field(), { target: { value: '0.1235' } });
    expect(onChange).toHaveBeenLastCalledWith('0.1235');
  });

  it('still caps at two decimals by default', () => {
    const onChange = vi.fn();
    render(<AmountField label='Amount' value='' onChange={onChange} min={0} />);
    fireEvent.change(field(), { target: { value: '0.123' } });
    expect(onChange).toHaveBeenLastCalledWith('0.12');
  });

  it('blocks a negative sign once min is non-negative', () => {
    render(<Host min={0} />);
    fireEvent.change(field(), { target: { value: '-8.5' } });
    expect(field()).toHaveValue('8.50');
  });

  it('strips typed thousand separators and caps at two decimals', () => {
    const onChange = vi.fn();
    render(<AmountField label='Amount' value='' onChange={onChange} min={0} />);
    fireEvent.change(field(), { target: { value: '1,234.567' } });
    expect(onChange).toHaveBeenLastCalledWith('1234.56');
  });

  it('shows the range error and marks the field invalid below min', () => {
    render(<Host initial='-2' min={0} rangeError='Amount out of range' />);
    expect(screen.getByRole('alert')).toHaveTextContent('Amount out of range');
    expect(field()).toHaveAttribute('aria-invalid', 'true');
  });

  it('supports required, disabled and an external error', () => {
    render(
      <Host initial='1' required disabled error='Amount required' />,
    );
    expect(field()).toBeDisabled();
    expect(field()).toHaveAttribute('aria-required', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Amount required');
  });
});
