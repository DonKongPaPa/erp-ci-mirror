import { ItemSearchSelect } from '../../client/components/erp/item-search-select';
import { runSelectSuite } from '../helpers/search-select-harness';

const rows = [
  {
    id: 'i-1',
    code: 'M001',
    name: 'Test Material One',
    spec: 'Spec Alpha',
    unit: 'piece',
  },
  {
    id: 'i-2',
    code: 'M002',
    name: 'Test Material Two',
    spec: 'Spec Beta',
    unit: 'piece',
  },
];

runSelectSuite({
  name: 'ItemSearchSelect',
  path: 'items/options',
  rows,
  Control: ItemSearchSelect,
  firstLabel: 'M001 Test Material One piece',
  firstValue: 'i-1',
  secondLabel: 'M002 Test Material Two piece',
  // 规格也在搜索词里，不只看编码与名称。
  filterTerm: 'Spec Alpha',
});
