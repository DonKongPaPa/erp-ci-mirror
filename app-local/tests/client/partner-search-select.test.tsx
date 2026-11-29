import { PartnerSearchSelect } from '../../client/components/erp/partner-search-select';
import { runSelectSuite } from '../helpers/search-select-harness';

runSelectSuite({
  name: 'PartnerSearchSelect',
  path: 'partners/options',
  rows: [
    { id: 'p-1', code: 'C001', name: 'Test Company One' },
    { id: 'p-2', code: 'C002', name: 'Test Company Two' },
  ],
  Control: PartnerSearchSelect,
  firstLabel: 'C001 Test Company One',
  firstValue: 'p-1',
  secondLabel: 'C002 Test Company Two',
  filterTerm: 'C001',
});
