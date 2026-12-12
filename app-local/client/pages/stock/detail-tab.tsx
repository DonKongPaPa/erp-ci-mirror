import { unitName, useItemDictionaries } from '../items/dictionaries.js';
import { useApiClient } from '@nocobase/app-client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { cn } from 'cn';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from 'react';

import { DataTable, type DataTableCardParts } from '#components/data-table';
import {
  SKELETON_ROW_COUNT,
  skeletonColumns,
  skeletonRows,
} from '#components/erp/list-skeleton';
import {
  FilterRow,
  FilterToggle,
  ListPage,
  ListSearch,
  ResultCount,
  SelectFilter,
  type FilterOption,
} from '#components/erp/list-page';
import { useEntityList } from '#components/erp/list-state';
import { Button } from '#components/ui/button';
import { ChevronDown, ChevronRight } from 'lucide-react';

import type { StockDetailRow } from './client.js';
import { formatAmount, formatQty } from './format.js';

/** 1280 起各仓库单独成列；更窄时收进一列「各仓库」，手机上收进卡片。 */
const WIDE_TABLE_QUERY = '(min-width: 1280px)';

function useWideTable(): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    const media = typeof window.matchMedia === 'function' ? window.matchMedia(WIDE_TABLE_QUERY) : undefined;
    if (media === undefined || typeof media.addEventListener !== 'function') return () => {};
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return useSyncExternalStore(
    subscribe,
    () => (typeof window.matchMedia === 'function' ? window.matchMedia(WIDE_TABLE_QUERY).matches : false),
    () => false,
  );
}

const NUMBER = 'flex justify-end tabular-nums';
const DASH = <span className='text-muted-foreground'>—</span>;

type QtyKey =
  | 'qty' | 'salesOccupiedQty' | 'productionOccupiedQty' | 'availableQty'
  | 'purchaseInTransitQty' | 'productionQty' | 'projectedAvailableQty';

/** 六类口径列：数量右对齐带千分位；可用数量为负标红，缺口不藏。 */
function qtyColumn(
  id: QtyKey,
  label: string,
  locale: string,
  negativeIsShortage = false,
): ColumnDef<StockDetailRow> {
  return {
    id,
    header: () => label,
    enableSorting: false,
    cell: ({ row }) => {
      const value = row.original[id];
      return (
        <span className={cn(NUMBER, negativeIsShortage && value < 0 && 'text-destructive')}>
          {formatQty(value, locale)}
        </span>
      );
    },
  };
}

function amountColumn(
  id: 'basePurchasePrice' | 'baseSalesPrice' | 'referenceAmount',
  label: string | ReactElement,
  locale: string,
): ColumnDef<StockDetailRow> {
  return {
    id,
    header: () => label,
    enableSorting: false,
    cell: ({ row }) => {
      const value = row.original[id];
      return (
        <span className={NUMBER}>
          {value === undefined || value === null ? DASH : formatAmount(value, locale)}
        </span>
      );
    },
  };
}

/** 一行里的各仓库数量：窄屏表格列与手机卡片共用。 */
function WarehouseLines({ row, locale }: { readonly row: StockDetailRow; readonly locale: string }): ReactElement {
  if (row.byWarehouse.length === 0) return DASH;
  return (
    <ul className='flex min-w-0 flex-col gap-0.5 text-sm'>
      {row.byWarehouse.map((entry) => (
        <li key={entry.warehouse.id} className='flex min-w-0 items-baseline gap-2'>
          <span className='min-w-0 break-words'>{entry.warehouse.name}</span>
          <span className='ml-auto shrink-0 tabular-nums'>{formatQty(entry.qty, locale)}</span>
        </li>
      ))}
    </ul>
  );
}

interface CategoryOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

/**
 * 库存明细查询（R-020 复刻补齐第二批，RS-INV-027）：`/stock` 的第三个页签，只读。
 * 行里自带物品摘要与仓库 id、名称，不另取清单对名字；仓库与类目两个筛选各自要对应清单的读权限。
 */
export default function StockDetailTab({
  tabs,
  description,
  canRead,
  canViewItems,
  warehouseOptions,
}: {
  readonly tabs: ReactNode;
  readonly description: ReactNode;
  /** inventory.stockView：没有就不发请求。 */
  readonly canRead: boolean;
  /** items.view：有才取类目清单做筛选项。 */
  readonly canViewItems: boolean;
  readonly warehouseOptions: readonly FilterOption[];
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const wide = useWideTable();
  const dictionaries = useItemDictionaries(true);
  /** 1280 以下各仓库收进展开行；开关按钮只在表格模式（md 起）显示，手机卡片本来就列仓库。 */
  const [expandedRows, setExpandedRows] = useState<ReadonlySet<string>>(() => new Set());
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  useEffect(() => {
    if (!canViewItems) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const page = await api.request<{ items: CategoryOption[] }>({
          path: 'item-categories?page=1&pageSize=100',
          signal: controller.signal,
        });
        setCategories(page.items);
      } catch {
        // 类目清单取不到（没有权限或请求失败）只是少了这一个筛选项，列表照常。
      }
    })();
    return () => controller.abort();
  }, [api, canViewItems, setCategories]);

  const list = useEntityList<StockDetailRow>({
    path: 'stock/detail',
    filterKeys: ['categoryId', 'warehouseId'],
    enabled: canRead,
  });
  const rows = list.rows;

  const has = useCallback(
    (key: 'basePurchasePrice' | 'baseSalesPrice' | 'referenceAmount') => rows.some((row) => key in row),
    [rows],
  );
  // 仓库列按当前页出现过的仓库取并集，次序跟着第一行。
  const warehouses = useMemo(() => {
    const seen = new Map<string, string>();
    for (const row of rows) {
      for (const entry of row.byWarehouse) {
        if (!seen.has(entry.warehouse.id)) seen.set(entry.warehouse.id, entry.warehouse.name);
      }
    }
    return [...seen].map(([id, name]) => ({ id, name }));
  }, [rows]);
  const qtyOf = (row: StockDetailRow, warehouseId: string): number | undefined =>
    row.byWarehouse.find((entry) => entry.warehouse.id === warehouseId)?.qty;

  const columns = useMemo<ColumnDef<StockDetailRow>[]>(() => [
    {
      id: 'itemCode',
      header: t('stock.columns.itemCode'),
      enableSorting: false,
      cell: ({ row }) => <span className='font-medium tabular-nums'>{row.original.item.code}</span>,
    },
    {
      id: 'itemName',
      header: t('stock.columns.itemName'),
      enableSorting: false,
      cell: ({ row }) => row.original.item.name || DASH,
    },
    {
      id: 'spec',
      header: t('stock.columns.spec'),
      enableSorting: false,
      cell: ({ row }) => row.original.item.spec || DASH,
    },
    {
      id: 'unit',
      header: t('stock.columns.unit'),
      enableSorting: false,
      cell: ({ row }) => unitName(dictionaries.data, row.original.item.unitCode) || DASH,
    },
    qtyColumn('qty', t('stock.columns.qty'), locale),
    qtyColumn('salesOccupiedQty', t('stock.columns.salesOccupied'), locale),
    qtyColumn('productionOccupiedQty', t('stock.columns.productionOccupied'), locale),
    qtyColumn('availableQty', t('stock.columns.available'), locale, true),
    qtyColumn('purchaseInTransitQty', t('stock.columns.purchaseInTransit'), locale),
    qtyColumn('productionQty', t('stock.columns.production'), locale),
    qtyColumn('projectedAvailableQty', t('stock.columns.projectedAvailable'), locale, true),
    ...(has('basePurchasePrice')
      ? [amountColumn('basePurchasePrice', t('stock.columns.basePurchasePrice'), locale)]
      : []),
    ...(has('baseSalesPrice')
      ? [amountColumn('baseSalesPrice', t('stock.columns.baseSalesPrice'), locale)]
      : []),
    ...(has('referenceAmount')
      ? [amountColumn(
        'referenceAmount',
        // 表头写「参考金额」，口径写在悬停说明里。
        <span title={t('stock.referenceAmountNote')}>{t('stock.columns.referenceAmount')}</span>,
        locale,
      )]
      : []),
    ...(wide
      ? warehouses.map((warehouse): ColumnDef<StockDetailRow> => ({
        id: `warehouse:${warehouse.id}`,
        header: warehouse.name,
        enableSorting: false,
        cell: ({ row }) => {
          const qty = qtyOf(row.original, warehouse.id);
          return <span className={NUMBER}>{qty === undefined ? DASH : formatQty(qty, locale)}</span>;
        },
      }))
      : [{
        id: 'warehouses',
        header: t('stock.columns.expandWarehouses'),
        enableSorting: false,
        // 各仓库收进展开行：按钮只做开关；手机卡片本来就在卡片里列仓库，按钮在卡片里隐藏。
        cell: ({ row }) => {
          const item = row.original;
          const open = expandedRows.has(item.item.id);
          return (
            <Button
              type='button'
              size='sm'
              variant='ghost'
              className='hidden md:inline-flex'
              aria-expanded={open}
              aria-label={`${t('stock.columns.expandWarehouses')} ${item.item.code}`}
              onClick={() => setExpandedRows((old: ReadonlySet<string>) => {
                const next = new Set(old);
                if (next.has(item.item.id)) next.delete(item.item.id);
                else next.add(item.item.id);
                return next;
              })}
            >
              {open
                ? <ChevronDown data-icon='inline-end' aria-hidden='true' />
                : <ChevronRight data-icon='inline-end' aria-hidden='true' />}
              {t('stock.columns.expandWarehouses')} ({item.byWarehouse.length})
            </Button>
          );
        },
      } satisfies ColumnDef<StockDetailRow>]),
  ], [ t, locale, has, warehouses, wide, expandedRows, dictionaries.data ]);

  const applied = Object.values(list.filters).filter(Boolean).length;
  const skeleton = list.skeleton;
  const categoryOptions = useMemo<readonly FilterOption[]>(
    () => categories.map((category) => ({ value: category.id, label: `${category.code} ${category.name}` })),
    [categories],
  );
  const searchLabel = t('stock.detailSearchLabel');

  const renderCard = useCallback(
    (row: { original: StockDetailRow }, _card: DataTableCardParts): ReactNode => {
      const entry = row.original;
      const fields: [string, number, boolean][] = [
        [t('stock.columns.qty'), entry.qty, false],
        [t('stock.columns.salesOccupied'), entry.salesOccupiedQty, false],
        [t('stock.columns.productionOccupied'), entry.productionOccupiedQty, false],
        [t('stock.columns.available'), entry.availableQty, true],
        [t('stock.columns.purchaseInTransit'), entry.purchaseInTransitQty, false],
        [t('stock.columns.production'), entry.productionQty, false],
        [t('stock.columns.projectedAvailable'), entry.projectedAvailableQty, true],
      ];
      return (
        <div className='flex flex-col gap-3'>
          <div className='flex min-w-0 flex-wrap items-baseline gap-2'>
            <span className='break-words font-medium tabular-nums'>{entry.item.code}</span>
            <span className='min-w-0 break-words'>{entry.item.name}</span>
          </div>
          <dl className='grid grid-cols-2 gap-x-4 gap-y-1 text-sm'>
            {fields.map(([label, value, shortage]) => (
              <div key={label} className='flex min-w-0 items-baseline justify-between gap-2'>
                <dt className='min-w-0 break-words text-muted-foreground'>{label}</dt>
                <dd className={cn('shrink-0 tabular-nums', shortage && value < 0 && 'text-destructive')}>
                  {formatQty(value, locale)}
                </dd>
              </div>
            ))}
            {has('basePurchasePrice') ? (
              <div className='flex min-w-0 items-baseline justify-between gap-2'>
                <dt className='min-w-0 break-words text-muted-foreground'>{t('stock.columns.basePurchasePrice')}</dt>
                <dd className='shrink-0 tabular-nums'>
                  {entry.basePurchasePrice === undefined || entry.basePurchasePrice === null
                    ? '—'
                    : formatAmount(entry.basePurchasePrice, locale)}
                </dd>
              </div>
            ) : null}
            {has('baseSalesPrice') ? (
              <div className='flex min-w-0 items-baseline justify-between gap-2'>
                <dt className='min-w-0 break-words text-muted-foreground'>{t('stock.columns.baseSalesPrice')}</dt>
                <dd className='shrink-0 tabular-nums'>
                  {entry.baseSalesPrice === undefined || entry.baseSalesPrice === null
                    ? '—'
                    : formatAmount(entry.baseSalesPrice, locale)}
                </dd>
              </div>
            ) : null}
            {has('referenceAmount') ? (
              <div className='flex min-w-0 items-baseline justify-between gap-2'>
                <dt className='min-w-0 break-words text-muted-foreground'>{t('stock.columns.referenceAmount')}</dt>
                <dd className='shrink-0 tabular-nums'>
                  {entry.referenceAmount === undefined ? '—' : formatAmount(entry.referenceAmount, locale)}
                </dd>
              </div>
            ) : null}
          </dl>
          <div className='text-sm'>
            <span className='font-medium'>{t('stock.columns.byWarehouse')}</span>
            <WarehouseLines row={entry} locale={locale} />
          </div>
        </div>
      );
    },
    [t, locale, has],
  );

  return (
    <ListPage title={t('stock.title')} description={description} tabs={tabs}>
      <DataTable<StockDetailRow>
        columns={
          skeleton
            ? skeletonColumns(columns, (row) => t('erp.list.loadingRow', { row }), false)
            : columns
        }
        data={skeleton ? skeletonRows<StockDetailRow>(SKELETON_ROW_COUNT) : rows}
        getRowId={(row, index) => (skeleton ? `skeleton-${index}` : row.item.id)}
        manualPagination
        rowCount={list.total}
        paginationState={list.paginationState}
        onPaginationChange={list.onPaginationChange}
        pageSizeOptions={list.pageSizeOptions}
        pageSize={20}
        loading={list.loading}
        loadingIdentity={list.requestPath}
        listState={list.listState}
        onRetry={list.reload}
        onClearFilters={list.clearable ? list.clearFilters : undefined}
        filtered={list.filtered}
        search={
          <ListSearch
            value={list.q}
            onSearch={list.setSearch}
            label={searchLabel}
          />
        }
        toolbar={() => (
          <FilterToggle
            expanded={filtersOpen}
            applied={applied}
            onClick={() => setFiltersOpen((open) => !open)}
          />
        )}
        filterPanel={
          filtersOpen ? (
            <FilterRow>
              {warehouseOptions.length > 0 ? (
                <SelectFilter
                  label={t('stock.filters.warehouse')}
                  value={list.filters.warehouseId ?? ''}
                  options={warehouseOptions}
                  onChange={(value) => list.setFilter('warehouseId', value)}
                />
              ) : null}
              {categoryOptions.length > 0 ? (
                <SelectFilter
                  label={t('stock.filters.category')}
                  value={list.filters.categoryId ?? ''}
                  options={categoryOptions}
                  onChange={(value) => list.setFilter('categoryId', value)}
                />
              ) : null}
            </FilterRow>
          ) : undefined
        }
        summary={<ResultCount count={list.total} />}
        renderCard={skeleton ? undefined : renderCard}
        renderExpandedRow={wide ? undefined : (row) => <WarehouseLines row={row.original} locale={locale} />}
        expandedRowIds={wide ? undefined : expandedRows}
        showSelectedCount={false}
        pagination={!skeleton}
        emptyMessage={t('stock.empty.detail')}
      />
    </ListPage>
  );
}
