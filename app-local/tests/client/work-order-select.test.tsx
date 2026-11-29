import { WorkOrderSelect } from '../../client/components/erp/work-order-select';
import { runSelectSuite } from '../helpers/search-select-harness';

runSelectSuite({
  name: 'WorkOrderSelect',
  path: 'work-orders',
  rows: [
    {
      id: 'w-1',
      docNo: 'WO-001',
      product: { code: 'P001', name: 'Test Product One' },
    },
    {
      id: 'w-2',
      docNo: 'WO-002',
      product: { code: 'P002', name: 'Test Product Two' },
    },
  ],
  Control: WorkOrderSelect,
  firstLabel: 'WO-001 Test Product One',
  firstValue: 'w-1',
  secondLabel: 'WO-002 Test Product Two',
  filterTerm: 'WO-001',
});
