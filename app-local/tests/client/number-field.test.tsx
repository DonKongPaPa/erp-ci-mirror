import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import {
  NumberField,
  type NumberFieldProps,
} from '../../client/components/erp/number-field';

function Host({
  initial = '',
  ...props
}: Partial<NumberFieldProps> & { readonly initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <NumberField
      label='Quantity'
      value={value}
      onChange={setValue}
      {...props}
    />
  );
}

const field = () => screen.getByRole('textbox', { name: 'Quantity' });

describe('NumberField', () => {
  it('renders the default value, unit suffix and decimal keypad hint', () => {
    render(<Host initial='12' unit=' 件' placeholder='Quantity' />);
    expect(field()).toHaveValue('12');
    expect(field()).toHaveAttribute('inputmode', 'decimal');
    expect(screen.getByText('件')).toBeInTheDocument();
    expect(field()).toHaveAttribute('placeholder', 'Quantity');
  });

  it('blocks a negative sign once min is non-negative', () => {
    render(<Host min={0} />);
    fireEvent.change(field(), { target: { value: '-5' } });
    expect(field()).toHaveValue('5');
  });

  it('allows a negative sign when min is negative', () => {
    render(<Host min={-10} />);
    fireEvent.change(field(), { target: { value: '-3.5' } });
    expect(field()).toHaveValue('-3.5');
  });

  it('limits decimals to precision and calls onChange with the cleaned value', () => {
    const onChange = vi.fn();
    render(
      <NumberField
        label='Quantity'
        value=''
        onChange={onChange}
        precision={2}
      />,
    );
    fireEvent.change(field(), { target: { value: '12.345' } });
    expect(onChange).toHaveBeenLastCalledWith('12.34');
  });

  it('steps with the arrow keys and clamps to max', () => {
    render(<Host initial='9' step={2} max={10} min={0} />);
    fireEvent.keyDown(field(), { key: 'ArrowUp' });
    expect(field()).toHaveValue('10');
    fireEvent.keyDown(field(), { key: 'ArrowDown' });
    expect(field()).toHaveValue('8');
  });

  it('shows the range error and marks the field invalid outside [min, max]', async () => {
    render(
      <Host
        initial='20'
        min={0}
        max={10}
        rangeError='Quantity out of range'
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Quantity out of range');
    expect(field()).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(field(), { target: { value: '5' } });
    await waitFor(() =>
      expect(screen.queryByRole('alert')).not.toBeInTheDocument(),
    );
  });

  it('disables input and exposes required and error text', () => {
    render(
      <Host
        initial='1'
        disabled
        required
        error='Quantity required'
        unit='件'
      />,
    );
    expect(field()).toBeDisabled();
    expect(field()).toHaveAttribute('aria-required', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Quantity required');
    expect(screen.getByText('件')).toBeInTheDocument();
  });
});
