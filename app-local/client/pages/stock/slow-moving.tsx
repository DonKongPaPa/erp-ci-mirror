import { useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';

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

import { formatDateTime, formatQty } from './format.js';
import { ITEMS_RESOURCE, itemLabel, useInventoryLookup } from './lookup.js';
import { LookupTruncationNotice } from './lookup-notice.js';
import { useReportCopy } from './report-copy.js';
import { NumberFilter } from './report-controls.js';
import { AGING_TIERS, type SlowMovingRow } from './report-model.js';
import { INVENTORY_RESOURCE } from '../warehouses/page-id.js';

const FILTER_KEYS = ['itemId', 'warehouseId', 'categoryId', 'qty', 'agingTier'] as const;
const NUMBER = 'flex justify-end tabular-nums';
const DASH = <span className='text-muted-foreground'>—</span>;

interface CategoryOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

/**
 * RS-INV-030 呆滞料查询（旧系统功能清单 §2.10）：总库存、最近出库日期、呆滞天数按读时算。
 * 档位是互斥区间 30 / 60 / 90 / 180 天；从未出库没有天数，归入 180 档。
 * 只读：读要 inventory.stockView，物品、仓库、类目的名字各自要对应读权限。
 */
export default function SlowMovingPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const { slowMoving: L } = useReportCopy();
  const stock = useCan({ resource: INVENTORY_RESOURCE, action: 'stockView' });
  const canRead = stock.can;
  const itemView = useCan({ resource: ITEMS_RESOURCE, action: 'view' });
  const warehouseView = useCan({ resource: INVENTORY_RESOURCE, action: 'warehouseView' });
  const lookup = useInventoryLookup({
    items: canRead && itemView.can,
    warehouses: canRead && warehouseView.can,
  });
  const [categories, setCategories] = useState<readonly CategoryOption[]>([]);
  useEffect(() => {
    if (!canRead || !itemView.can) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const result = await api.request<{ items: readonly CategoryOption[] }>({
          path: 'item-categories?page=1&pageSize=100',
          signal: controller.signal,
        });
        if (!controller.signal.aborted) setCategories(result.items);
      } catch {
        // 类目清单取不到只是少一个筛选项，列表照常。
      }
    })();
    return () => controller.abort();
  }, [api, canRead, itemView.can]);

  const list = useEntityList<SlowMovingRow>({
    path: 'stock/slow-moving',
    filterKeys: FILTER_KEYS,
    enabled: canRead,
    pending: stock.isPending || lookup.pending,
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
  const categoryOptions = useMemo<readonly FilterOption[]>(
    () => categories.map((category) => ({ value: category.id, label: `${category.code} ${category.name}` })),
    [categories],
  );
  const tierOptions = useMemo<readonly FilterOption[]>(
    () => AGING_TIERS.map((tier) => ({ value: tier, label: L.tierOptions[tier] })),
    [L],
  );
  const nameOf = useCallback(
    (row: SlowMovingRow) => {
      const item = lookup.item(row.itemId);
      return item
        ? { code: item.code, name: item.name, spec: item.spec }
        : { code: t('stock.unknownItem'), name: '', spec: null };
    },
    [lookup, t],
  );
  const warehouseOf = useCallback(
    (row: SlowMovingRow): string =>
      lookup.warehouse(row.warehouseId)?.name ?? t('stock.unknownWarehouse'),
    [lookup, t],
  );

  const columns = useMemo<ColumnDef<SlowMovingRow>[]>(
    () => [
      { id: 'itemCode', header: L.columns.itemCode, cell: ({ row }) => <span className='font-medium tabular-nums'>{nameOf(row.original).code}</span> },
      { id: 'itemName', header: L.columns.itemName, cell: ({ row }) => nameOf(row.original).name || DASH },
      { id: 'spec', header: L.columns.spec, cell: ({ row }) => nameOf(row.original).spec || DASH },
      { id: 'warehouse', header: L.columns.warehouse, cell: ({ row }) => warehouseOf(row.original) },
      { id: 'batchNo', header: L.columns.batch, cell: ({ row }) => row.original.batchNo || DASH },
      { id: 'qty', header: L.columns.totalQty, cell: ({ row }) => <span className={NUMBER}>{formatQty(row.original.qty, locale)}</span> },
      { id: 'lastOutboundAt', header: L.columns.lastOutboundAt, cell: ({ row }) => row.original.lastOutboundAt ? formatDateTime(row.original.lastOutboundAt, locale) : L.neverOutbound },
      { id: 'idleDays', header: L.columns.idleDays, cell: ({ row }) => <span className={NUMBER}>{row.original.idleDays === null ? L.neverOutbound : row.original.idleDays}</span> },
    ],
    [L, locale, nameOf, warehouseOf],
  );

  const exportColumns = useMemo<readonly ExportColumn<SlowMovingRow>[]>(
    () => [
      { key: 'itemCode', label: L.columns.itemCode, value: (row) => nameOf(row).code },
      { key: 'itemName', label: L.columns.itemName, value: (row) => nameOf(row).name },
      { key: 'spec', label: L.columns.spec, value: (row) => nameOf(row).spec ?? '' },
      { key: 'warehouse', label: L.columns.warehouse, value: (row) => warehouseOf(row) },
      { key: 'batchNo', label: L.columns.batch, value: (row) => row.batchNo },
      { key: 'qty', label: L.columns.totalQty, value: (row) => formatQty(row.qty, locale) },
      { key: 'lastOutboundAt', label: L.columns.lastOutboundAt, value: (row) => row.lastOutboundAt === null ? L.neverOutbound : formatDateTime(row.lastOutboundAt, locale) },
      { key: 'idleDays', label: L.columns.idleDays, value: (row) => row.idleDays === null ? L.neverOutbound : String(row.idleDays) },
    ],
    [L, locale, nameOf, warehouseOf],
  );
  const generate = () => {
    list.reload();
    setGeneratedPath(list.requestPath);
  };
  const exportResult = () => {
    downloadCsv('slow-moving.csv', toCsv(exportColumns, list.rows));
  };

  return (
    <ListPage title={t('slowMoving.title')} description={t('slowMoving.description')}>
      <LookupTruncationNotice truncated={lookup.truncated} />
      <DataTable<SlowMovingRow>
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
        emptyMessage={t('slowMoving.empty')}
        toolbar={() => (
          <div className='flex flex-wrap items-center gap-2'>
            <FilterToggle
              expanded={filtersOpen}
              applied={Object.values(list.filters).filter(Boolean).length}
              onClick={() => setFiltersOpen((open) => !open)}
            />
            <Button type='button' onClick={generate}>{t('slowMoving.generate')}</Button>
            <Button type='button' variant='outline' disabled={!generated || list.rows.length === 0} onClick={exportResult}>
              {t('slowMoving.export')}
            </Button>
          </div>
        )}
        filterPanel={filtersOpen ? (
          <FilterRow>
            <SelectFilter label={L.filters.item} value={list.filters.itemId ?? ''} options={itemOptions} onChange={(value) => list.setFilter('itemId', value)} />
            <SelectFilter label={L.filters.warehouse} value={list.filters.warehouseId ?? ''} options={warehouseOptions} onChange={(value) => list.setFilter('warehouseId', value)} />
            {categoryOptions.length > 0 ? (
              <SelectFilter label={L.filters.category} value={list.filters.categoryId ?? ''} options={categoryOptions} onChange={(value) => list.setFilter('categoryId', value)} />
            ) : null}
            <NumberFilter label={L.filters.qty} value={list.filters.qty ?? ''} onChange={(text) => list.setFilter('qty', text)} />
            <SelectFilter label={L.filters.agingTier} value={list.filters.agingTier ?? ''} options={tierOptions} onChange={(value) => list.setFilter('agingTier', value)} />
          </FilterRow>
        ) : undefined}
        summary={<ResultCount count={list.total} />}
      />
    </ListPage>
  );
}
