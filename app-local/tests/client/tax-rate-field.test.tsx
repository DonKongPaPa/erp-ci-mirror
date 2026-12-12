import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import {
  defaultDictRate,
  taxRateChoices,
  type DictEntry,
} from '../../client/components/erp/options';
import { TaxRateField } from '../../client/components/erp/tax-rate-field';

const entry = (
  code: string,
  name: string,
  rate: number | null,
  isDefault: boolean,
  sort: number,
): DictEntry => ({
  id: code,
  dictType: 'tax_rate',
  code,
  name,
  rate,
  isDefault,
  sort,
});

/** 同一个输入默认没有选项也要能手输；档位来自字典的 rate，不是 code。 */
function Host({
  initial = '13',
  onChange,
}: {
  readonly initial?: string;
  readonly onChange?: (value: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <TaxRateField
      id='tax-rate'
      label='Tax rate'
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
      rangeError='The tax rate must be between 0 and 100'
      choices={taxRateChoices([
        entry('TR-00', '0%', 0, false, 0),
        entry('TR-06', '6%', 6, false, 1),
        entry('TR-09', '9%', 9, false, 2),
        entry('TR-13', '13%', 13, true, 3),
      ])}
    />
  );
}

const field = () => screen.getByLabelText('Tax rate');

describe('tax_rate 字典的取值', () => {
  it('默认值取「设常用」那档的 rate，不是 code', () => {
    expect(
      defaultDictRate([
        entry('TR-00', '0%', 0, false, 0),
        entry('TR-13', '13%', 13, true, 3),
      ]),
    ).toBe('13');
  });

  it('没有设常用时取 sort 最小的那档 rate', () => {
    expect(
      defaultDictRate([
        entry('TR-13', '13%', 13, false, 3),
        entry('TR-06', '6%', 6, false, 1),
      ]),
    ).toBe('6');
  });

  it('档位选项的 value 是 rate、label 是字典名称', () => {
    expect(
      taxRateChoices([
        entry('TR-13', '13%', 13, false, 3),
        entry('TR-06', '6%', 6, false, 1),
        entry('TR-X', '没有数值', null, false, 0),
      ]),
    ).toEqual([
      { value: '6', label: '6%' },
      { value: '13', label: '13%' },
    ]);
  });
});

describe('TaxRateField', () => {
  it('输入框显示的是默认档位的 rate（13），不是字典 code（TR-13）', () => {
    render(<Host initial={defaultDictRate([entry('TR-13', '13%', 13, true, 3)])} />);
    expect(field()).toHaveValue('13');
    expect(field()).not.toHaveValue('TR-13');
  });

  it('下拉列出字典档位，选中后回传数值字符串', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Host onChange={onChange} />);

    await user.click(field());
    expect(await screen.findByRole('option', { name: '13%' }, { timeout: 15_000 })).toBeVisible();
    expect(screen.getByRole('option', { name: '6%' })).toBeVisible();
    expect(screen.getByRole('option', { name: '9%' })).toBeVisible();
    expect(screen.getByRole('option', { name: '0%' })).toBeVisible();

    await user.click(screen.getByRole('option', { name: '6%' }));
    expect(onChange).toHaveBeenCalledWith('6');
    expect(field()).toHaveValue('6');
  });

  it('档位之外仍可直接手输小数（7.5）', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Host onChange={onChange} />);

    await user.clear(field());
    await user.type(field(), '7.5');
    expect(onChange).toHaveBeenCalledWith('7.5');
    expect(field()).toHaveValue('7.5');
  });

  it('超过 100 仍按旧规则给出范围提示，而不是静默接受', async () => {
    render(<Host />);
    fireEvent.change(field(), { target: { value: '101' } });
    expect(field()).toHaveValue('101');
    expect(await screen.findByRole('alert')).toHaveTextContent('0 and 100');
  });
});
