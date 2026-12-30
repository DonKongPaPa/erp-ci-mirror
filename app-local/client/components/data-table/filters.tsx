/**
 * 筛选字段的兼容出口：字段外壳与行内排版已并进共享筛选面板
 * (`client/components/erp/filter-panel.tsx`)。手机上的 Sheet 只由共享的
 * `FilterPanel` 渲染，这里不再有第二套筛选实现。
 */
export {
  FilterField as DataTableFilter,
  type FilterFieldProps as DataTableFilterProps,
  FilterFieldInline as DataTableInlineFilters,
} from '../erp/filter-panel.js';
