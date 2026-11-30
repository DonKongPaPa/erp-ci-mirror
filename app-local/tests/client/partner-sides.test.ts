import { describe, expect, it } from 'vitest';

import {
  partnerReasonsOfSide,
  partnerSideOfReason,
} from '../../shared/partner-sides';

/** 复核点名的五个原因 + 六个原有原因的判侧，前后端共用同一份纯函数。 */
describe('R-096 出入库原因判侧（前后端共用）', () => {
  it.each([
    ['purchase_return', 'suppliers'],
    ['other_out', 'suppliers'],
    ['sales_return', 'customers'],
    ['production_receipt', null],
    ['internal_use', null],
    ['purchase_receipt', 'suppliers'],
    ['other_in', 'suppliers'],
    ['sales_issue', 'customers'],
  ] as const)('%s → %s', (reason, side) => {
    expect(partnerSideOfReason(reason)).toBe(side);
  });

  it('空值与陌生原因判无侧，筛选集合与判定同源', () => {
    expect(partnerSideOfReason(null)).toBeNull();
    expect(partnerSideOfReason(undefined)).toBeNull();
    expect(partnerSideOfReason('mystery')).toBeNull();
    for (const reason of partnerReasonsOfSide('suppliers')) {
      expect(partnerSideOfReason(reason)).toBe('suppliers');
    }
    for (const reason of partnerReasonsOfSide('customers')) {
      expect(partnerSideOfReason(reason)).toBe('customers');
    }
  });
});
