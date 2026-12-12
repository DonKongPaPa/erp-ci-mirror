import { renderWithApp } from '@nocobase/app-testing/client';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import {
  RECORD_CARD_FIELD_LIMIT,
  RecordCard,
} from '../../client/components/erp/record-card.js';

describe('规则 43 手机卡：关键字段上限', () => {
  it('传五项只渲染前三项，后两项不上卡', async () => {
    await renderWithApp(
      <RecordCard
        to='/customers/c1'
        title='Sample Buyer Co.'
        fields={[
          { label: 'Field one', value: 'Value one' },
          { label: 'Field two', value: 'Value two' },
          { label: 'Field three', value: 'Value three' },
          { label: 'Field four', value: 'Value four' },
          { label: 'Field five', value: 'Value five' },
        ]}
      />,
    );

    const title = screen.getByRole('link', { name: 'Sample Buyer Co.' });
    const card = title.closest('[data-slot="record-card"]');
    expect(card).not.toBeNull();
    if (card === null) throw new Error('找不到手机卡');
    const scope = within(card as HTMLElement);
    expect(RECORD_CARD_FIELD_LIMIT).toBe(3);
    expect(scope.getAllByRole('term')).toHaveLength(3);
    for (const text of [
      'Field one',
      'Value one',
      'Field two',
      'Value two',
      'Field three',
      'Value three',
    ]) {
      expect(scope.getByText(text)).toBeVisible();
    }
    for (const text of [
      'Field four',
      'Value four',
      'Field five',
      'Value five',
    ]) {
      expect(scope.queryByText(text)).toBeNull();
    }
  });
});
