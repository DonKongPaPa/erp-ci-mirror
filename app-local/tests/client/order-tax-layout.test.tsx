import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

import { taxRateChoices } from '../../client/components/erp/options';
import { TaxRateField } from '../../client/components/erp/tax-rate-field';

const WAIT = { timeout: 15_000 };

const CHOICES = taxRateChoices([
  {
    id: 'tr0', dictType: 'tax_rate', code: 'TR-00', name: '0%',
    rate: 0, isDefault: true, sort: 0,
  },
  {
    id: 'tr13', dictType: 'tax_rate', code: 'TR-13', name: '13%',
    rate: 13, isDefault: false, sort: 1,
  },
]);

function Host() {
  const [value, setValue] = useState('0');
  return (
    <TaxRateField
      label='Tax rate'
      value={value}
      onChange={setValue}
      choices={CHOICES}
    />
  );
}

describe('tax rate popup in a narrow line cell', () => {
  it('opens a popup wide enough to read the档位 in one row', async () => {
    const user = userEvent.setup();
    render(<Host />);

    // 先等触发器真的出现，再打开；选项要真的列出，不能只断言一个静态 class。
    await user.click(await screen.findByLabelText('Tax rate', {}, WAIT));
    const options = await screen.findAllByRole('option', {}, WAIT);
    expect(options.length).toBeGreaterThan(0);
    expect(options.map((one) => one.textContent)).toEqual(
      expect.arrayContaining(['0%', '13%']),
    );

    const popup = document.querySelector('[data-slot="combobox-content"]');
    expect(popup).not.toBeNull();
    // jsdom 不计算 Tailwind 的布局，宽度只能靠类守：窄触发器不能把弹层压成竖排。
    expect(popup).toHaveClass('min-w-[12rem]');
  });
});
