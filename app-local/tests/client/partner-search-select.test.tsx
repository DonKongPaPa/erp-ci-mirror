import type { ArchiveSelectProps } from '../../client/components/erp/search-select';
import { PartnerSearchSelect } from '../../client/components/erp/partner-search-select';
import { runSelectSuite } from '../helpers/search-select-harness';

const rows = [
  { id: 'p-1', code: 'C001', name: 'Test Company One' },
  { id: 'p-2', code: 'C002', name: 'Test Company Two' },
];
const common = {
  rows,
  firstLabel: 'C001 Test Company One',
  firstValue: 'p-1',
  secondLabel: 'C002 Test Company Two',
  filterTerm: 'C001',
} as const;

runSelectSuite({
  name: 'CustomerSearchSelect',
  path: 'customers/options',
  Control: (props: ArchiveSelectProps) => <PartnerSearchSelect {...props} kind='customer' />,
  ...common,
});

runSelectSuite({
  name: 'SupplierSearchSelect',
  path: 'suppliers/options',
  Control: (props: ArchiveSelectProps) => <PartnerSearchSelect {...props} kind='supplier' />,
  ...common,
});
