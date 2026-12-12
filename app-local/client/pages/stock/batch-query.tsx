import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useCallback, useMemo, useState, type ReactElement } from 'react';

import { DataTable } from '#components/data-table';
import { downloadCsv, toCsv, type ExportColumn } from '#components/erp/list-import-export-csv';
import {
  FilterRow,
  FilterToggle,
  ListPage,
  ResultCount,
  SelectFilter,
  type FilterOption,
} from '#components/erp/list-page';
import { useEntityList } from '#components/erp/list-state';
import { Button } from '#components/ui/button';

import { dateInputValue, endOfDay, formatQty, startOfDay } from './format.js';
import { ITEMS_RESOURCE, itemLabel, useInventoryLookup } from './lookup.js';
import { LookupTruncationNotice } from './lookup-notice.js';
import { useReportCopy } from './report-copy.js';
import { DateInput, NumberFilter, TextFilter } from './report-controls.js';
import type { BatchRow } from './report-model.js';
import { INVENTORY_RESOURCE } from '../warehouses/page-id.js';

/** 六项筛选都写进地址栏；换筛选就作废「已生成」，必须再点一次生成才能导出。 */
const FILTER_KEYS = ['itemId', 'warehouseId', 'batchNo', 'from', 'to', 'qty'] as const;
const NUMBER = 'flex justify-end tabular-nums';
const DASH = <span className='text-muted-foreground'>—</span>;

/**
 * RS-INV-029 批次查询（旧系统功能清单 §2.10）：按批次维度展示现存量，先生成报表再导出。
 * 六项筛选的物品 / 仓库 / 批次号 / 日期从 / 日期到 / 库存数量全部来自地址栏，刷新可恢复。
 * 只读：读要 inventory.stockView，物料与仓库的名字各自要对应读权限。
 */
export default function BatchQueryPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const { batchQuery: L } = useReportCopy();
  const canRead = useCan({ resource: INVENTORY_RESOURCE, action: 'stockView' }).can;
  const stockPending = useCan({ resource: INVENTORY_RESOURCE, action: 'stockView' }).isPending;
  const itemView = useCan({ resource: ITEMS_RESOURCE, action: 'view' });
  const warehouseView = useCan({ resource: INVENTORY_RESOURCE, action: 'warehouseView' });
  const lookup = useInventoryLookup({
    items: canRead && itemView.can,
    warehouses: canRead && warehouseView.can,
  });
  const list = useEntityList<BatchRow>({
    path: 'stock/batches',
    filterKeys: FILTER_KEYS,
    enabled: canRead,
    pending: stockPending || lookup.pending,
  });
  const [filtersOpen, setFiltersOpen] = useState(false);
  // 记住生成时的查询串：改了筛选就自然失效，不必用 effect 去重置状态。
  const [generatedPath, setGeneratedPath] = useState<string | null>(null);
  const generated = generatedPath === list.requestPath;

  const itemOptions = useMemo<readonly FilterOption[]>(() => {
    const active = lookup.items.filter((item) => item.status === 'active');
    const chosen = lookup.item(list.filters.itemId ?? '');
    return (chosen && chosen.status !== 'active' ? [chosen, ...active] : active).map(
      (item) => ({ value: item.id, label: itemLabel(item) }),
    );
  }, [lookup, list.filters.itemId]);
  const warehouseOptions = useMemo<readonly FilterOption[]>(
    () => lookup.warehouses.map((warehouse) => ({ value: warehouse.id, label: warehouse.name })),
    [lookup],
  );
  const nameOf = useCallback(
    (row: BatchRow) => {
      const item = lookup.item(row.itemId);
      return item
        ? { code: item.code, name: item.name, spec: item.spec, unit: item.unitCode }
        : { code: t('stock.unknownItem'), name: '', spec: null, unit: '' };
    },
    [lookup, t],
  );
  const warehouseOf = useCallback(
    (row: BatchRow): string =>
      lookup.warehouse(row.warehouseId)?.name ?? t('stock.unknownWarehouse'),
    [lookup, t],
  );

  const columns = useMemo<ColumnDef<BatchRow>[]>(
    () => [
      { id: 'itemCode', header: L.columns.itemCode, cell: ({ row }) => <span className='font-medium tabular-nums'>{nameOf(row.original).code}</span> },
      { id: 'itemName', header: L.columns.itemName, cell: ({ row }) => nameOf(row.original).name || DASH },
      { id: 'spec', header: L.columns.spec, cell: ({ row }) => nameOf(row.original).spec || DASH },
      { id: 'unit', header: L.columns.unit, cell: ({ row }) => nameOf(row.original).unit || DASH },
      { id: 'warehouse', header: L.columns.warehouse, cell: ({ row }) => warehouseOf(row.original) },
      { id: 'batchNo', header: L.columns.batch, cell: ({ row }) => row.original.batchNo || DASH },
      { id: 'qty', header: L.columns.qty, cell: ({ row }) => <span className={NUMBER}>{formatQty(row.original.qty, locale)}</span> },
    ],
    [L, locale, nameOf, warehouseOf],
  );

  const exportColumns = useMemo<readonly ExportColumn<BatchRow>[]>(
    () => [
      { key: 'itemCode', label: L.columns.itemCode, value: (row) => nameOf(row).code },
      { key: 'itemName', label: L.columns.itemName, value: (row) => nameOf(row).name },
      { key: 'spec', label: L.columns.spec, value: (row) => nameOf(row).spec ?? '' },
      { key: 'unit', label: L.columns.unit, value: (row) => nameOf(row).unit },
      { key: 'warehouse', label: L.columns.warehouse, value: (row) => warehouseOf(row) },
      { key: 'batchNo', label: L.columns.batch, value: (row) => row.batchNo },
      { key: 'qty', label: L.columns.qty, value: (row) => formatQty(row.qty, locale) },
    ],
    [L, locale, nameOf, warehouseOf],
  );
  const generate = () => {
    list.reload();
    setGeneratedPath(list.requestPath);
  };
  const exportResult = () => {
    downloadCsv('batch-query.csv', toCsv(exportColumns, list.rows));
  };

  return (
    <ListPage title={t('batchQuery.title')} description={t('batchQuery.description')}>
      <LookupTruncationNotice truncated={lookup.truncated} />
      <DataTable<BatchRow>
        columns={columns}
        data={list.rows}
        getRowId={(row) => `${row.itemId}|${row.warehouseId}|${row.batchNo}`}
        manualPagination
        rowCount={list.total}
        paginationState={list.paginationState}
        onPaginationChange={list.onPaginationChange}
        pageSizeOptions={list.pageSizeOptions}
        loading={list.loading}
        loadingIdentity={list.requestPath}
        listState={list.listState}
        onRetry={list.reload}
        onClearFilters={list.clearable ? list.clearFilters : undefined}
        filtered={list.filtered}
        emptyMessage={t('batchQuery.empty')}
        toolbar={() => (
          <div className='flex flex-wrap items-center gap-2'>
            <FilterToggle
              expanded={filtersOpen}
              applied={Object.values(list.filters).filter(Boolean).length}
              onClick={() => setFiltersOpen((open) => !open)}
            />
            <Button type='button' onClick={generate}>{t('batchQuery.generate')}</Button>
            <Button type='button' variant='outline' disabled={!generated || list.rows.length === 0} onClick={exportResult}>
              {t('batchQuery.export')}
            </Button>
          </div>
        )}
        filterPanel={filtersOpen ? (
          <FilterRow>
            <SelectFilter label={L.filters.item} value={list.filters.itemId ?? ''} options={itemOptions} onChange={(value) => list.setFilter('itemId', value)} />
            <SelectFilter label={L.filters.warehouse} value={list.filters.warehouseId ?? ''} options={warehouseOptions} onChange={(value) => list.setFilter('warehouseId', value)} />
            <TextFilter label={L.filters.batchNo} value={list.filters.batchNo ?? ''} onChange={(text) => list.setFilter('batchNo', text.trim())} />
            <DateInput label={L.filters.from} value={dateInputValue(list.filters.from ?? '')} onChange={(text) => list.setFilter('from', startOfDay(text))} />
            <DateInput label={L.filters.to} value={dateInputValue(list.filters.to ?? '')} onChange={(text) => list.setFilter('to', endOfDay(text))} />
            <NumberFilter label={L.filters.qty} value={list.filters.qty ?? ''} onChange={(text) => list.setFilter('qty', text)} />
          </FilterRow>
        ) : undefined}
        summary={<ResultCount count={list.total} />}
      />
    </ListPage>
  );
}
