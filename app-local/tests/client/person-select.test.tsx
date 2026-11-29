import { PersonSelect } from '../../client/components/erp/person-select';
import { runSelectSuite } from '../helpers/search-select-harness';

runSelectSuite({
  name: 'PersonSelect',
  path: 'person-options',
  rows: [
    {
      userId: 'u-1',
      name: 'Test Person One',
      departmentId: 'd-1',
      departmentName: 'Test Department One',
      // 收窄端点不会回这些列；即使夹具里有，选项里也不能出现。
      email: 'person-one@example.invalid',
      phone: '10000000000',
    },
    {
      userId: 'u-2',
      name: 'Test Person Two',
      departmentId: 'd-1',
      departmentName: 'Test Department One',
    },
  ],
  Control: PersonSelect,
  firstLabel: 'Test Person One',
  firstValue: 'u-1',
  secondLabel: 'Test Person Two',
  filterTerm: 'Person One',
  forbidden: ['person-one@example.invalid', '10000000000'],
});
