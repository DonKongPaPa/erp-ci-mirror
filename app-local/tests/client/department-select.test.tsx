import { DepartmentSelect } from '../../client/components/erp/department-select';
import { runSelectSuite } from '../helpers/search-select-harness';

runSelectSuite({
  name: 'DepartmentSelect',
  path: 'department-options',
  rows: [
    { id: 'd-1', name: 'Test Department One' },
    { id: 'd-2', name: 'Test Department Two' },
  ],
  Control: DepartmentSelect,
  firstLabel: 'Test Department One',
  firstValue: 'd-1',
  secondLabel: 'Test Department Two',
  filterTerm: 'Department One',
});
