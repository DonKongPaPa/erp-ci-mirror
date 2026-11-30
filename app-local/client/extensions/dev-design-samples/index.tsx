import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { ChevronDownIcon, SparklesIcon, XIcon } from 'lucide-react';
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useSearchParams } from 'react-router';

import { DataTable, DataTableColumnHeader } from '#components/data-table';
import { DatePicker } from '#components/date-picker';
import { AmountField } from '#components/erp/amount-field';
import {
  FilterRow,
  FilterToggle,
  ListPage,
  ListSearch,
  ListTabs,
  ResultCount,
  SelectFilter,
} from '#components/erp/list-page';
import { RowActions } from '#components/row-actions';
import { Badge } from '#components/ui/badge';
import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import { Label } from '#components/ui/label';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '#components/ui/popover';
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '#components/ui/sheet';
import { Switch } from '#components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '#components/ui/toggle-group';

import {
  ORDER_PRESETS,
  ORDER_SORT_COLUMNS,
  ORDER_STATUSES,
  PAGE_SIZE_OPTIONS,
  PEOPLE,
  SAMPLE_ORDERS,
  SAMPLE_STOCK,
  STOCK_SORT_COLUMNS,
  SUPPLIERS,
  WAREHOUSES,
  applyPreset,
  presetMatches,
  filterOrders,
  filterStock,
  formatDecimal,
  highlightTerms,
  pageSlice,
  readSampleQuery,
  sortRows,
  switchView,
  writeSampleQuery,
  type OrderRow,
  type OrderStatus,
  type SampleQuery,
  type StockRow,
} from './model.js';
import { Highlight, OrderCard, StockCard, StatusBadge } from './cards.js';
import { Assistant, type AssistantHandle } from './assistant.js';
import type { ChatPanelState } from './chat-panel.js';
import { ArchivePicker, type PickerLabels } from './picker.js';
import { NARROW_QUERY, WIDE_QUERY, useMediaQuery } from './viewport.js';

/**
 * R-101 列表的搜索、筛选与移动端密度打样页（`/dev/design-samples/list`，只在开发构建登记，R-073）。
 *
 * 「现状」复刻现在的主线：订单搜单号 / 备注 / 供应商的整串子串，现存量只搜批次；手机卡片是
 * DataTable 的默认实现（一个字段一行）。「打样」执行 R-101：切词、多词同时满足、命中高亮、
 * 筛选等于高级搜索、条件写 URL、手机卡片两列字段；第二版补档案多选选择器、预设场景与
 * 列表页的 AI 查询演示。
 *
 * 数据与逻辑都在页面内（`model.ts` / `ai-demo.ts`），不调真实端点与模型；真实契约见设计稿。
 */

function pickerLabels(
  t: ReturnType<typeof useTranslation>['t'],
  field: string,
  unit: string,
): PickerLabels {
  return {
    all: t('devTools.designSamples.all'),
    selected: t('devTools.designSamples.picker.selected'),
    unit,
    title: t('devTools.designSamples.picker.title', { label: field }),
    description: t('devTools.designSamples.picker.description'),
    searchPlaceholder: t('devTools.designSamples.picker.searchPlaceholder'),
    selectedRegion: t('devTools.designSamples.picker.selectedRegion'),
    noMatch: t('devTools.designSamples.picker.noMatch'),
    clear: t('devTools.designSamples.picker.clear'),
    confirm: t('devTools.designSamples.picker.confirm'),
    remove: t('devTools.designSamples.picker.remove'),
  };
}

function Dash(): ReactElement {
  return <span className='text-muted-foreground'>—</span>;
}

function dateLabel(
  t: ReturnType<typeof useTranslation>['t'],
  from: string,
  to: string,
): string {
  if (from && to) return t('devTools.designSamples.dateRange', { from, to });
  if (from) return t('devTools.designSamples.dateFromOnly', { from });
  return t('devTools.designSamples.dateToOnly', { to });
}

interface Chip {
  readonly id: string;
  readonly label: string;
  readonly remove: () => void;
}

function ActiveFilterChips({
  chips,
  onClear,
}: {
  readonly chips: readonly Chip[];
  readonly onClear: () => void;
}): ReactElement | null {
  const { t } = useTranslation();
  if (chips.length === 0) return null;
  return (
    <div
      data-testid='active-filter-chips'
      className='flex flex-wrap items-center gap-1.5'
    >
      {chips.map((chip) => (
        <Button
          key={chip.id}
          type='button'
          variant='secondary'
          size='sm'
          className='h-7 gap-1 rounded-full px-2 text-xs font-normal'
          aria-label={t('devTools.designSamples.removeFilter', {
            label: chip.label,
          })}
          onClick={chip.remove}
        >
          {chip.label}
          <XIcon aria-hidden='true' className='size-3' />
        </Button>
      ))}
      <Button
        type='button'
        variant='ghost'
        size='sm'
        className='h-7 px-2 text-xs'
        onClick={onClear}
      >
        {t('devTools.designSamples.clearFilters')}
      </Button>
    </div>
  );
}

function FilterSection({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className='flex flex-col gap-1.5'>
      <span className='text-xs font-medium text-muted-foreground'>{label}</span>
      {children}
    </div>
  );
}

function ArchiveFilter({
  id,
  label,
  values,
  choices,
  unit,
  narrow,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly values: readonly string[];
  readonly choices: readonly { value: string; label: string }[];
  readonly unit: string;
  readonly narrow: boolean;
  readonly onChange: (values: readonly string[]) => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <FilterSection label={label}>
      <ArchivePicker
        id={id}
        label={label}
        values={values}
        choices={choices}
        labels={pickerLabels(t, label, unit)}
        narrow={narrow}
        onChange={onChange}
      />
    </FilterSection>
  );
}

function RangeFields({
  label,
  min,
  max,
  outMin,
  outMax,
  onMin,
  onMax,
  precision,
  suffix,
}: {
  readonly label: string;
  readonly min: string;
  readonly max: string;
  readonly outMin: string;
  readonly outMax: string;
  readonly onMin: (value: string) => void;
  readonly onMax: (value: string) => void;
  readonly precision: number;
  readonly suffix: string;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <FilterSection label={label}>
      <div className='grid grid-cols-2 gap-2'>
        <div className='flex min-w-0 flex-col gap-1'>
          <Label
            htmlFor={`${label}-${suffix}-min`}
            className='text-xs font-normal text-muted-foreground'
          >
            {t('devTools.designSamples.rangeFrom')}
          </Label>
          <AmountField
            id={`${label}-${suffix}-min`}
            label={`${label} ${t('devTools.designSamples.rangeFrom')}`}
            value={min}
            onChange={onMin}
            precision={precision}
            placeholder={outMin}
          />
        </div>
        <div className='flex min-w-0 flex-col gap-1'>
          <Label
            htmlFor={`${label}-${suffix}-max`}
            className='text-xs font-normal text-muted-foreground'
          >
            {t('devTools.designSamples.rangeTo')}
          </Label>
          <AmountField
            id={`${label}-${suffix}-max`}
            label={`${label} ${t('devTools.designSamples.rangeTo')}`}
            value={max}
            onChange={onMax}
            precision={precision}
            placeholder={outMax}
          />
        </div>
      </div>
    </FilterSection>
  );
}

function StatusChips({
  values,
  onChange,
}: {
  readonly values: readonly OrderStatus[];
  readonly onChange: (next: readonly OrderStatus[]) => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <FilterSection label={t('devTools.designSamples.statusLabel')}>
      <div className='flex flex-wrap gap-1.5'>
        {ORDER_STATUSES.map((status) => {
          const pressed = values.includes(status);
          return (
            <Button
              key={status}
              type='button'
              size='sm'
              variant={pressed ? 'secondary' : 'outline'}
              aria-pressed={pressed}
              data-testid={`status-chip-${status}`}
              onClick={() =>
                onChange(
                  pressed
                    ? values.filter((value) => value !== status)
                    : [...values, status],
                )
              }
            >
              {t(`devTools.designSamples.status.${status}`)}
            </Button>
          );
        })}
      </div>
    </FilterSection>
  );
}

function OrderFilterPanel({
  query,
  patch,
  narrow,
}: {
  readonly query: SampleQuery;
  readonly patch: (change: Partial<SampleQuery>) => void;
  readonly narrow: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const supplierChoices = useMemo(
    () =>
      SUPPLIERS.map((supplier) => ({
        value: supplier.id,
        label: `${supplier.code} ${supplier.name}`,
      })),
    [],
  );
  const personChoices = useMemo(
    () =>
      PEOPLE.map((person) => ({
        value: person.id,
        label: person.name,
      })),
    [],
  );
  return (
    <>
      <StatusChips
        values={query.status}
        onChange={(status) => patch({ status })}
      />
      <ArchiveFilter
        id='filter-supplier'
        label={t('devTools.designSamples.supplier')}
        values={query.supplierIds}
        choices={supplierChoices}
        unit={t('devTools.designSamples.picker.unitSupplier')}
        narrow={narrow}
        onChange={(supplierIds) => patch({ supplierIds })}
      />
      <ArchiveFilter
        id='filter-handler'
        label={t('devTools.designSamples.handler')}
        values={query.handlerUserIds}
        choices={personChoices}
        unit={t('devTools.designSamples.picker.unitPerson')}
        narrow={narrow}
        onChange={(handlerUserIds) => patch({ handlerUserIds })}
      />
      <FilterSection label={t('devTools.designSamples.orderDate')}>
        <div className='grid grid-cols-2 gap-2'>
          <DatePicker
            label={t('devTools.designSamples.dateFrom')}
            value={query.dateFrom}
            onChange={(dateFrom) => patch({ dateFrom })}
          />
          <DatePicker
            label={t('devTools.designSamples.dateTo')}
            value={query.dateTo}
            onChange={(dateTo) => patch({ dateTo })}
          />
        </div>
      </FilterSection>
      <RangeFields
        label={t('devTools.designSamples.amount')}
        min={query.amountMin}
        max={query.amountMax}
        outMin='0.00'
        outMax='99999.99'
        onMin={(amountMin) => patch({ amountMin })}
        onMax={(amountMax) => patch({ amountMax })}
        precision={2}
        suffix='amount'
      />
    </>
  );
}

function StockFilterPanel({
  query,
  patch,
  narrow,
}: {
  readonly query: SampleQuery;
  readonly patch: (change: Partial<SampleQuery>) => void;
  readonly narrow: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const itemChoices = useMemo(() => {
    const seen = new Map<string, string>();
    for (const row of SAMPLE_STOCK) {
      seen.set(row.itemId, `${row.itemCode} ${row.itemName}`);
    }
    return [...seen].map(([value, label]) => ({ value, label }));
  }, []);
  const warehouseChoices = useMemo(
    () =>
      WAREHOUSES.map((warehouse) => ({
        value: warehouse.id,
        label: `${warehouse.code} ${warehouse.name}`,
      })),
    [],
  );
  return (
    <>
      <ArchiveFilter
        id='filter-item'
        label={t('devTools.designSamples.item')}
        values={query.itemIds}
        choices={itemChoices}
        unit={t('devTools.designSamples.picker.unitItem')}
        narrow={narrow}
        onChange={(itemIds) => patch({ itemIds })}
      />
      <ArchiveFilter
        id='filter-warehouse'
        label={t('devTools.designSamples.warehouse')}
        values={query.warehouseIds}
        choices={warehouseChoices}
        unit={t('devTools.designSamples.picker.unitWarehouse')}
        narrow={narrow}
        onChange={(warehouseIds) => patch({ warehouseIds })}
      />
      <FilterSection label={t('devTools.designSamples.updatedAt')}>
        <div className='grid grid-cols-2 gap-2'>
          <DatePicker
            label={t('devTools.designSamples.dateFrom')}
            value={query.dateFrom}
            onChange={(dateFrom) => patch({ dateFrom })}
          />
          <DatePicker
            label={t('devTools.designSamples.dateTo')}
            value={query.dateTo}
            onChange={(dateTo) => patch({ dateTo })}
          />
        </div>
      </FilterSection>
      <RangeFields
        label={t('devTools.designSamples.quantity')}
        min={query.qtyMin}
        max={query.qtyMax}
        outMin='0.0000'
        outMax='9999.9999'
        onMin={(qtyMin) => patch({ qtyMin })}
        onMax={(qtyMax) => patch({ qtyMax })}
        precision={4}
        suffix='qty'
      />
      <div className='flex items-center justify-between gap-2'>
        <Label htmlFor='filter-has-batch' className='font-normal'>
          {t('devTools.designSamples.onlyWithBatch')}
        </Label>
        <Switch
          id='filter-has-batch'
          checked={query.hasBatch}
          onCheckedChange={(checked) => patch({ hasBatch: checked })}
        />
      </div>
    </>
  );
}

function DetailDialog({
  detail,
  onClose,
}: {
  readonly detail:
    | { readonly kind: 'order'; readonly row: OrderRow }
    | { readonly kind: 'stock'; readonly row: StockRow }
    | null;
  readonly onClose: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const fields: readonly { label: string; value: ReactNode }[] =
    detail === null
      ? []
      : detail.kind === 'order'
        ? [
            {
              label: t('devTools.designSamples.orderNo'),
              value: detail.row.orderNo,
            },
            {
              label: t('devTools.designSamples.orderDate'),
              value: detail.row.orderDate,
            },
            {
              label: t('devTools.designSamples.latestDeliveryDate'),
              value: detail.row.latestDeliveryDate || <Dash />,
            },
            {
              label: t('devTools.designSamples.supplier'),
              value: detail.row.supplierName,
            },
            {
              label: t('devTools.designSamples.items'),
              value: detail.row.itemNames,
            },
            {
              label: t('devTools.designSamples.amount'),
              value: `¥ ${formatDecimal(detail.row.amount, 2)}`,
            },
            {
              label: t('devTools.designSamples.statusLabel'),
              value: <StatusBadge status={detail.row.status} />,
            },
            {
              label: t('devTools.designSamples.project'),
              value: detail.row.projectLabel || <Dash />,
            },
            {
              label: t('devTools.designSamples.handler'),
              value: detail.row.handlerName,
            },
            {
              label: t('devTools.designSamples.remark'),
              value: detail.row.remark || <Dash />,
            },
          ]
        : [
            {
              label: t('devTools.designSamples.itemCode'),
              value: detail.row.itemCode,
            },
            {
              label: t('devTools.designSamples.itemName'),
              value: detail.row.itemName,
            },
            {
              label: t('devTools.designSamples.spec'),
              value: detail.row.spec || <Dash />,
            },
            {
              label: t('devTools.designSamples.warehouse'),
              value: detail.row.warehouseName,
            },
            {
              label: t('devTools.designSamples.batchNo'),
              value: detail.row.batchNo || <Dash />,
            },
            {
              label: t('devTools.designSamples.quantity'),
              value: `${formatDecimal(detail.row.quantity, 4)} ${detail.row.unit}`,
            },
            {
              label: t('devTools.designSamples.updatedAt'),
              value: detail.row.updatedAt,
            },
          ];
  return (
    <Dialog
      open={detail !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className='sm:max-w-lg'>
        <DialogHeader>
          <DialogTitle>
            {detail === null
              ? ''
              : detail.kind === 'order'
                ? detail.row.orderNo
                : detail.row.itemName}
          </DialogTitle>
          <DialogDescription>
            {t('devTools.designSamples.detailExplain')}
          </DialogDescription>
        </DialogHeader>
        <dl className='grid grid-cols-2 gap-3 text-sm'>
          {fields.map((field) => (
            <div key={field.label} className='flex min-w-0 flex-col gap-0.5'>
              <dt className='text-xs text-muted-foreground'>{field.label}</dt>
              <dd className='min-w-0 break-words'>{field.value}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}

export default function DesignSamplesPage(): ReactElement {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const query = readSampleQuery(params);
  const narrow = useMediaQuery(NARROW_QUERY);
  const wide = useMediaQuery(WIDE_QUERY);
  const assistantRef = useRef<AssistantHandle>(null);
  const [panel, setPanel] = useState<ChatPanelState | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [detail, setDetail] = useState<
    | { readonly kind: 'order'; readonly row: OrderRow }
    | { readonly kind: 'stock'; readonly row: StockRow }
    | null
  >(null);

  const patch = useCallback(
    (change: Partial<SampleQuery>) => {
      setParams(writeSampleQuery({ ...query, ...change, page: 1 }), {
        replace: true,
      });
    },
    [query, setParams],
  );
  const goToPage = useCallback(
    (page: number) => {
      setParams(writeSampleQuery({ ...query, page }), { replace: true });
    },
    [query, setParams],
  );

  const filteredOrders =
    query.view === 'orders' ? filterOrders(SAMPLE_ORDERS, query) : [];
  const filteredStock =
    query.view === 'stock' ? filterStock(SAMPLE_STOCK, query) : [];
  const total =
    query.view === 'orders' ? filteredOrders.length : filteredStock.length;
  const orderPage = pageSlice(
    sortRows(filteredOrders, query.sort, query.order),
    query.page,
    query.pageSize,
  );
  const stockPage = pageSlice(
    sortRows(filteredStock, query.sort, query.order),
    query.page,
    query.pageSize,
  );
  const terms = useMemo(
    () => (query.mode === 'sample' ? highlightTerms(query.q) : []),
    [query.mode, query.q],
  );

  const statusLabel = (status: OrderStatus): string =>
    t(`devTools.designSamples.status.${status}`);
  const supplierOf = (id: string): string =>
    SUPPLIERS.find((supplier) => supplier.id === id)?.name ?? id;
  const itemOf = (id: string): string => {
    const row = SAMPLE_STOCK.find((candidate) => candidate.itemId === id);
    return row ? `${row.itemCode} ${row.itemName}` : id;
  };
  const warehouseOf = (id: string): string =>
    WAREHOUSES.find((warehouse) => warehouse.id === id)?.name ?? id;
  const personOf = (id: string): string =>
    PEOPLE.find((person) => person.id === id)?.name ?? id;

  interface ChipSpec {
    readonly id: string;
    readonly label: string;
    readonly clear: Partial<SampleQuery>;
  }

  // chip 与预设、AI 条件草案共用这一个函数：两处文案一致，不会各写一套。
  const chipSpecs = (target: SampleQuery): readonly ChipSpec[] => {
    const specs: ChipSpec[] = [];
    for (const status of target.status) {
      specs.push({
        id: `status-${status}`,
        label: statusLabel(status),
        clear: {
          status: target.status.filter((value) => value !== status),
        },
      });
    }
    const archiveChip = (
      key: 'supplier' | 'item' | 'warehouse' | 'handler',
      values: readonly string[],
      nameOf: (id: string) => string,
      countKey: string,
      clear: Partial<SampleQuery>,
    ): void => {
      if (values.length === 0) return;
      specs.push({
        id: key,
        label:
          values.length === 1
            ? nameOf(values[0] ?? '')
            : t(countKey, { count: values.length }),
        clear,
      });
    };
    archiveChip(
      'supplier',
      target.supplierIds,
      supplierOf,
      'devTools.designSamples.chip.supplierCount',
      { supplierIds: [] },
    );
    archiveChip(
      'item',
      target.itemIds,
      itemOf,
      'devTools.designSamples.chip.itemCount',
      { itemIds: [] },
    );
    archiveChip(
      'warehouse',
      target.warehouseIds,
      warehouseOf,
      'devTools.designSamples.chip.warehouseCount',
      { warehouseIds: [] },
    );
    archiveChip(
      'handler',
      target.handlerUserIds,
      personOf,
      'devTools.designSamples.chip.handlerCount',
      { handlerUserIds: [] },
    );
    if (target.dateFrom || target.dateTo) {
      specs.push({
        id: 'date',
        label: dateLabel(t, target.dateFrom, target.dateTo),
        clear: { dateFrom: '', dateTo: '' },
      });
    }
    if (target.amountMin || target.amountMax) {
      specs.push({
        id: 'amount',
        label:
          target.amountMin && target.amountMax
            ? t('devTools.designSamples.amountRange', {
                from: target.amountMin,
                to: target.amountMax,
              })
            : target.amountMin
              ? t('devTools.designSamples.amountFrom', {
                  from: target.amountMin,
                })
              : t('devTools.designSamples.amountTo', { to: target.amountMax }),
        clear: { amountMin: '', amountMax: '' },
      });
    }
    if (target.qtyMin || target.qtyMax) {
      specs.push({
        id: 'qty',
        label:
          target.qtyMin && target.qtyMax
            ? t('devTools.designSamples.qtyRange', {
                from: target.qtyMin,
                to: target.qtyMax,
              })
            : target.qtyMin
              ? t('devTools.designSamples.qtyFrom', { from: target.qtyMin })
              : t('devTools.designSamples.qtyTo', { to: target.qtyMax }),
        clear: { qtyMin: '', qtyMax: '' },
      });
    }
    if (target.hasBatch) {
      specs.push({
        id: 'has-batch',
        label: t('devTools.designSamples.onlyWithBatch'),
        clear: { hasBatch: false },
      });
    }
    return specs;
  };

  const chips: Chip[] = chipSpecs(query).map((spec) => ({
    id: spec.id,
    label: spec.label,
    remove: () => patch(spec.clear),
  }));

  // 角标与用户看到的 chip 一一对应：状态每选一个各一枚，档案每个字段一枚。
  const chipCount = chips.length;
  const filtered = Boolean(query.q) || chipCount > 0;
  // 本地数据没有服务端的 listState：有搜索或筛选且一条不剩时交给共享空态「无结果」。
  const localListState = total === 0 && filtered ? 'no-results' : undefined;

  const clearAll = (): void => {
    setParams(
      writeSampleQuery({
        ...query,
        q: '',
        status: [],
        supplierIds: [],
        itemIds: [],
        warehouseIds: [],
        handlerUserIds: [],
        dateFrom: '',
        dateTo: '',
        amountMin: '',
        amountMax: '',
        qtyMin: '',
        qtyMax: '',
        hasBatch: false,
        page: 1,
      }),
      { replace: true },
    );
  };

  const orderColumns = useMemo<ColumnDef<OrderRow>[]>(() => {
    const open = (row: OrderRow): void => setDetail({ kind: 'order', row });
    const text = (value: string): ReactNode =>
      query.mode === 'sample' ? (
        <span className='min-w-0 break-words'>
          <Highlight text={value} terms={terms} />
        </span>
      ) : (
        value
      );
    const sortable =
      (label: string): ColumnDef<OrderRow>['header'] =>
      ({ column }) => <DataTableColumnHeader column={column} title={label} />;
    const columns: ColumnDef<OrderRow>[] = [
      {
        id: 'orderNo',
        header: sortable(t('devTools.designSamples.orderNo')),
        cell: ({ row }) => (
          <Button
            type='button'
            variant='ghost'
            size='sm'
            className='h-auto min-h-8 min-w-0 justify-start px-0 py-0 font-mono font-medium hover:underline'
            onClick={() => open(row.original)}
          >
            {text(row.original.orderNo)}
          </Button>
        ),
      },
      {
        id: 'orderDate',
        header: sortable(t('devTools.designSamples.orderDate')),
        cell: ({ row }) => (
          <span className='tabular-nums'>{row.original.orderDate}</span>
        ),
      },
    ];
    if (query.mode === 'sample') {
      columns.push(
        {
          id: 'supplierName',
          header: t('devTools.designSamples.supplier'),
          enableSorting: false,
          cell: ({ row }) => text(row.original.supplierName),
        },
        {
          id: 'itemNames',
          header: t('devTools.designSamples.items'),
          enableSorting: false,
          cell: ({ row }) => (
            <span className='block max-w-56 truncate'>
              {text(row.original.itemNames)}
            </span>
          ),
        },
        {
          id: 'amount',
          header: sortable(t('devTools.designSamples.amount')),
          cell: ({ row }) => (
            <span className='block text-right tabular-nums'>
              ¥ {formatDecimal(row.original.amount, 2)}
            </span>
          ),
        },
      );
    }
    columns.push(
      {
        id: 'status',
        header: sortable(t('devTools.designSamples.statusLabel')),
        cell: ({ row }) => <StatusBadge status={row.original.status} />,
      },
      {
        id: 'latestDeliveryDate',
        header: sortable(t('devTools.designSamples.latestDeliveryDate')),
        cell: ({ row }) => row.original.latestDeliveryDate || <Dash />,
      },
      {
        id: 'project',
        header: t('devTools.designSamples.project'),
        enableSorting: false,
        cell: ({ row }) => row.original.projectLabel || <Dash />,
      },
      {
        id: 'remark',
        header: t('devTools.designSamples.remark'),
        enableSorting: false,
        cell: ({ row }) =>
          row.original.remark ? (
            <span className='block max-w-56 truncate'>
              {text(row.original.remark)}
            </span>
          ) : (
            <Dash />
          ),
      },
      {
        id: 'actions',
        header: () => (
          <span className='sr-only'>{t('erp.fields.actions')}</span>
        ),
        enableSorting: false,
        cell: ({ row }) => (
          <RowActions
            label={t('devTools.designSamples.actionsFor', {
              name: row.original.orderNo,
            })}
            actions={[
              {
                key: 'open',
                label: t('devTools.designSamples.open'),
                onClick: () => open(row.original),
              },
            ]}
          />
        ),
      },
    );
    return columns;
  }, [query.mode, t, terms]);

  const stockColumns = useMemo<ColumnDef<StockRow>[]>(() => {
    const open = (row: StockRow): void => setDetail({ kind: 'stock', row });
    const text = (value: string): ReactNode =>
      query.mode === 'sample' ? (
        <span className='min-w-0 break-words'>
          <Highlight text={value} terms={terms} />
        </span>
      ) : (
        value
      );
    const sortable =
      (label: string): ColumnDef<StockRow>['header'] =>
      ({ column }) => <DataTableColumnHeader column={column} title={label} />;
    return [
      {
        id: 'itemCode',
        header: sortable(t('devTools.designSamples.itemCode')),
        cell: ({ row }) => (
          <Button
            type='button'
            variant='ghost'
            size='sm'
            className='h-auto min-h-8 min-w-0 justify-start px-0 py-0 font-mono font-medium hover:underline'
            onClick={() => open(row.original)}
          >
            {text(row.original.itemCode)}
          </Button>
        ),
      },
      {
        id: 'itemName',
        header: sortable(t('devTools.designSamples.itemName')),
        cell: ({ row }) => text(row.original.itemName),
      },
      {
        id: 'spec',
        header: t('devTools.designSamples.spec'),
        enableSorting: false,
        cell: ({ row }) =>
          row.original.spec ? text(row.original.spec) : <Dash />,
      },
      {
        id: 'unit',
        header: t('devTools.designSamples.unit'),
        enableSorting: false,
        cell: ({ row }) => row.original.unit,
      },
      {
        id: 'warehouseName',
        header: t('devTools.designSamples.warehouse'),
        enableSorting: false,
        cell: ({ row }) => text(row.original.warehouseName),
      },
      {
        id: 'batchNo',
        header: t('devTools.designSamples.batchNo'),
        enableSorting: false,
        cell: ({ row }) => text(row.original.batchNo) || <Dash />,
      },
      {
        id: 'quantity',
        header: sortable(t('devTools.designSamples.quantity')),
        cell: ({ row }) => (
          <span className='block text-right tabular-nums'>
            {formatDecimal(row.original.quantity, 4)} {row.original.unit}
          </span>
        ),
      },
      {
        id: 'actions',
        header: () => (
          <span className='sr-only'>{t('erp.fields.actions')}</span>
        ),
        enableSorting: false,
        cell: ({ row }) => (
          <RowActions
            label={t('devTools.designSamples.actionsFor', {
              name: row.original.itemName,
            })}
            actions={[
              {
                key: 'open',
                label: t('devTools.designSamples.open'),
                onClick: () => open(row.original),
              },
            ]}
          />
        ),
      },
    ];
  }, [query.mode, t, terms]);

  const columnLabel = (column: { id: string }): ReactNode => {
    const labels: Record<string, string> = {
      orderNo: t('devTools.designSamples.orderNo'),
      orderDate: t('devTools.designSamples.orderDate'),
      supplierName: t('devTools.designSamples.supplier'),
      itemNames: t('devTools.designSamples.items'),
      amount: t('devTools.designSamples.amount'),
      status: t('devTools.designSamples.statusLabel'),
      latestDeliveryDate: t('devTools.designSamples.latestDeliveryDate'),
      project: t('devTools.designSamples.project'),
      remark: t('devTools.designSamples.remark'),
      itemCode: t('devTools.designSamples.itemCode'),
      itemName: t('devTools.designSamples.itemName'),
      spec: t('devTools.designSamples.spec'),
      unit: t('devTools.designSamples.unit'),
      warehouseName: t('devTools.designSamples.warehouse'),
      batchNo: t('devTools.designSamples.batchNo'),
      quantity: t('devTools.designSamples.quantity'),
    };
    return labels[column.id] ?? column.id;
  };

  const searchLabel =
    query.view === 'orders'
      ? t('devTools.designSamples.searchOrders')
      : t('devTools.designSamples.searchStock');
  const orderTabLabel = t('devTools.designSamples.viewOrders');
  const stockTabLabel = t('devTools.designSamples.viewStock');

  // 预设场景：点一下清空条件并套用一组（状态多选 + 档案多选 + 日期 / 金额区间）。
  const presetItems = ORDER_PRESETS.map((preset) => {
    const target = applyPreset(query, preset);
    return {
      preset,
      target,
      label: t(`devTools.designSamples.presets.${preset.labelKey}.label`),
      summary: chipSpecs(target)
        .map((spec) => spec.label)
        .join(' + '),
      active: presetMatches(query, preset),
    };
  });
  const activePreset = presetItems.find((item) => item.active);
  const presetScenarios =
    query.mode === 'sample' && query.view === 'orders' ? (
      narrow ? (
        <section
          data-testid='preset-scenarios'
          className='flex flex-col gap-1.5 rounded-lg border border-border p-1.5'
        >
          {/* 手机：一行可横滑的场景 chip，等价说明放在下面一行；桌面仍是三张卡片。 */}
          <div
            data-testid='preset-chips'
            className='flex gap-1.5 overflow-x-auto'
          >
            {presetItems.map((item) => (
              <Button
                key={item.preset.id}
                type='button'
                size='sm'
                variant={item.active ? 'secondary' : 'outline'}
                aria-pressed={item.active}
                data-testid={`preset-${item.preset.id}`}
                className='shrink-0 whitespace-nowrap'
                onClick={() =>
                  setParams(writeSampleQuery(item.target), { replace: true })
                }
              >
                {item.label}
              </Button>
            ))}
          </div>
          <p
            data-testid='preset-equivalent'
            className='truncate text-xs text-muted-foreground'
            title={
              activePreset
                ? t('devTools.designSamples.presets.equivalent', {
                    conditions: activePreset.summary,
                  })
                : undefined
            }
          >
            {activePreset
              ? t('devTools.designSamples.presets.equivalent', {
                  conditions: activePreset.summary,
                })
              : t('devTools.designSamples.presets.mobileHint')}
          </p>
        </section>
      ) : (
        <section
          data-testid='preset-scenarios'
          className='flex flex-col gap-2 rounded-lg border border-border p-3'
        >
          <span className='text-xs font-medium text-muted-foreground'>
            {t('devTools.designSamples.presets.title')}
          </span>
          <div className='grid gap-2 sm:grid-cols-3'>
            {presetItems.map((item) => (
              <Button
                key={item.preset.id}
                type='button'
                variant='outline'
                data-testid={`preset-${item.preset.id}`}
                className='h-auto flex-col items-start gap-1 whitespace-normal p-3 text-left'
                onClick={() =>
                  setParams(writeSampleQuery(item.target), { replace: true })
                }
              >
                <span className='text-sm font-medium'>{item.label}</span>
                <span className='text-xs font-normal text-muted-foreground'>
                  {t('devTools.designSamples.presets.equivalent', {
                    conditions: item.summary,
                  })}
                </span>
              </Button>
            ))}
          </div>
        </section>
      )
    ) : null;

  const filterPanel =
    query.mode === 'sample' ? (
      <div className='flex flex-col gap-3'>
        {presetScenarios}
        <ActiveFilterChips chips={chips} onClear={clearAll} />
      </div>
    ) : query.view === 'orders' ? (
      <FilterRow>
        {query.mode === 'current' ? (
          <SelectFilter
            label={t('devTools.designSamples.statusLabel')}
            value={query.status[0] ?? ''}
            options={ORDER_STATUSES.map((status) => ({
              value: status,
              label: statusLabel(status),
            }))}
            onChange={(value) =>
              patch({
                status: value ? [value as OrderStatus] : [],
              })
            }
          />
        ) : null}
        <DatePicker
          label={t('devTools.designSamples.dateFrom')}
          value={query.dateFrom}
          onChange={(dateFrom) => patch({ dateFrom })}
        />
        <DatePicker
          label={t('devTools.designSamples.dateTo')}
          value={query.dateTo}
          onChange={(dateTo) => patch({ dateTo })}
        />
      </FilterRow>
    ) : (
      <FilterRow>
        <SelectFilter
          label={t('devTools.designSamples.warehouse')}
          value={query.warehouseIds[0] ?? ''}
          options={WAREHOUSES.map((warehouse) => ({
            value: warehouse.id,
            label: warehouse.name,
          }))}
          onChange={(warehouseId) =>
            patch({ warehouseIds: warehouseId ? [warehouseId] : [] })
          }
        />
        <SelectFilter
          label={t('devTools.designSamples.item')}
          value={query.itemIds[0] ?? ''}
          options={[
            ...new Map(
              SAMPLE_STOCK.map((row) => [
                row.itemId,
                { value: row.itemId, label: row.itemName },
              ]),
            ).values(),
          ]}
          onChange={(itemId) => patch({ itemIds: itemId ? [itemId] : [] })}
        />
      </FilterRow>
    );

  const filterBody =
    query.view === 'orders' ? (
      <OrderFilterPanel query={query} patch={patch} narrow={narrow} />
    ) : (
      <StockFilterPanel query={query} patch={patch} narrow={narrow} />
    );
  const filterButton = (
    <Button variant='outline' aria-expanded={filterOpen}>
      {t('erp.list.filters')}
      <ChevronDownIcon
        aria-hidden='true'
        className={filterOpen ? 'rotate-180' : undefined}
      />
      {chipCount > 0 ? (
        <Badge variant='secondary' data-testid='filter-badge'>
          {chipCount}
        </Badge>
      ) : null}
    </Button>
  );
  const filterControl =
    query.mode === 'sample' ? (
      narrow ? (
        <Sheet open={filterOpen} onOpenChange={setFilterOpen}>
          <SheetTrigger render={filterButton} />
          <SheetContent
            side='bottom'
            data-testid='filter-sheet'
            className='max-h-dvh gap-0'
          >
            <SheetHeader>
              <SheetTitle>{t('erp.list.filters')}</SheetTitle>
            </SheetHeader>
            <div
              data-testid='filter-sheet-body'
              className='flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-2'
            >
              {filterBody}
            </div>
            <SheetFooter className='flex-row justify-end border-t'>
              <Button variant='outline' onClick={clearAll}>
                {t('devTools.designSamples.clearFilters')}
              </Button>
              <Button onClick={() => setFilterOpen(false)}>
                {t('devTools.designSamples.done')}
              </Button>
            </SheetFooter>
          </SheetContent>
        </Sheet>
      ) : (
        <Popover open={filterOpen} onOpenChange={setFilterOpen}>
          <PopoverTrigger render={filterButton} />
          <PopoverContent
            align='start'
            className='w-88 gap-3'
            data-testid='filter-popover'
          >
            {filterBody}
          </PopoverContent>
        </Popover>
      )
    ) : (
      <FilterToggle
        expanded={filterOpen || chipCount > 0}
        applied={chipCount}
        onClick={() => setFilterOpen(!filterOpen)}
      />
    );

  const showFilterPanel =
    query.mode === 'sample' ? true : filterOpen || chipCount > 0;

  // 手机没有底部提问条（NocoCRM 的做法），从列表工具条上的图标进全屏面板。
  const aiButton =
    narrow && query.view === 'orders' ? (
      <Button
        type='button'
        variant='outline'
        size='icon'
        aria-label={t('devTools.designSamples.ai.askAi')}
        data-testid='ai-open'
        onClick={() => assistantRef.current?.open()}
      >
        <SparklesIcon aria-hidden='true' className='size-4' />
      </Button>
    ) : null;

  return (
    <div className={panel?.open && wide ? 'xl:pr-112' : undefined}>
      <ListPage
        title={t('devTools.designSamples.title')}
        description={t('devTools.designSamples.description')}
        actions={
          <ToggleGroup
            value={[query.mode]}
            onValueChange={(value) => {
              const next = value[0];
              if (next === 'sample' || next === 'current') {
                patch({ mode: next });
              }
            }}
            aria-label={t('devTools.designSamples.modeLabel')}
          >
            <ToggleGroupItem value='current'>
              {t('devTools.designSamples.modeCurrent')}
            </ToggleGroupItem>
            <ToggleGroupItem value='sample'>
              {t('devTools.designSamples.modeSample')}
            </ToggleGroupItem>
          </ToggleGroup>
        }
        tabs={
          <ListTabs
            items={[
              { key: 'orders', label: orderTabLabel },
              { key: 'stock', label: stockTabLabel },
            ]}
            value={query.view}
            onChange={(key) => {
              setParams(
                writeSampleQuery(
                  switchView(query, key === 'stock' ? 'stock' : 'orders'),
                ),
                { replace: true },
              );
            }}
          />
        }
      >
        {query.view === 'orders' ? (
          <DataTable<OrderRow>
            columns={orderColumns}
            data={orderPage}
            getRowId={(row) => row.id}
            manualPagination
            rowCount={total}
            paginationState={{
              pageIndex: query.page - 1,
              pageSize: query.pageSize,
            }}
            onPaginationChange={(updater) => {
              const current = {
                pageIndex: query.page - 1,
                pageSize: query.pageSize,
              };
              const next =
                typeof updater === 'function' ? updater(current) : updater;
              goToPage(next.pageIndex + 1);
            }}
            manualSorting
            sortingState={[{ id: query.sort, desc: query.order === 'desc' }]}
            onSortingChange={(updater) => {
              const current = [
                { id: query.sort, desc: query.order === 'desc' },
              ];
              const next =
                typeof updater === 'function' ? updater(current) : updater;
              const first = next[0];
              if (!first) return;
              patch({
                sort: first.id,
                order: first.desc ? 'desc' : 'asc',
              });
            }}
            sortableColumns={ORDER_SORT_COLUMNS}
            pageSize={query.pageSize}
            pageSizeOptions={PAGE_SIZE_OPTIONS}
            showSelectedCount={false}
            emptyMessage={t('devTools.designSamples.empty')}
            listState={localListState}
            filtered={filtered}
            onClearFilters={clearAll}
            getColumnLabel={columnLabel}
            search={
              <ListSearch
                value={query.q}
                onSearch={(value) => patch({ q: value })}
                label={searchLabel}
                debounceMs={query.mode === 'sample' ? 250 : 300}
                focusOnMount={!narrow}
              />
            }
            toolbar={() => (
              <>
                {aiButton}
                {filterControl}
                <ResultCount count={total} />
              </>
            )}
            filterPanel={showFilterPanel ? filterPanel : undefined}
            renderCard={
              query.mode === 'sample'
                ? (row, card) => (
                    <OrderCard
                      row={row.original}
                      terms={terms}
                      actions={card.actions}
                      onOpen={(value) =>
                        setDetail({ kind: 'order', row: value })
                      }
                    />
                  )
                : undefined
            }
          />
        ) : (
          <DataTable<StockRow>
            columns={stockColumns}
            data={stockPage}
            getRowId={(row) => row.id}
            manualPagination
            rowCount={total}
            paginationState={{
              pageIndex: query.page - 1,
              pageSize: query.pageSize,
            }}
            onPaginationChange={(updater) => {
              const current = {
                pageIndex: query.page - 1,
                pageSize: query.pageSize,
              };
              const next =
                typeof updater === 'function' ? updater(current) : updater;
              goToPage(next.pageIndex + 1);
            }}
            manualSorting
            sortingState={[{ id: query.sort, desc: query.order === 'desc' }]}
            onSortingChange={(updater) => {
              const current = [
                { id: query.sort, desc: query.order === 'desc' },
              ];
              const next =
                typeof updater === 'function' ? updater(current) : updater;
              const first = next[0];
              if (!first) return;
              patch({
                sort: first.id,
                order: first.desc ? 'desc' : 'asc',
              });
            }}
            sortableColumns={STOCK_SORT_COLUMNS}
            pageSize={query.pageSize}
            pageSizeOptions={PAGE_SIZE_OPTIONS}
            showSelectedCount={false}
            emptyMessage={t('devTools.designSamples.empty')}
            listState={localListState}
            filtered={filtered}
            onClearFilters={clearAll}
            getColumnLabel={columnLabel}
            search={
              <ListSearch
                value={query.q}
                onSearch={(value) => patch({ q: value })}
                label={searchLabel}
                debounceMs={query.mode === 'sample' ? 250 : 300}
                focusOnMount={!narrow}
              />
            }
            toolbar={() => (
              <>
                {aiButton}
                {filterControl}
                <ResultCount count={total} />
              </>
            )}
            filterPanel={showFilterPanel ? filterPanel : undefined}
            renderCard={
              query.mode === 'sample'
                ? (row, card) => (
                    <StockCard
                      row={row.original}
                      terms={terms}
                      actions={card.actions}
                      onOpen={(value) =>
                        setDetail({ kind: 'stock', row: value })
                      }
                    />
                  )
                : undefined
            }
          />
        )}
        {query.view === 'orders' ? (
          <Assistant
            ref={assistantRef}
            query={query}
            total={total}
            narrow={narrow}
            describePatch={(change) =>
              chipSpecs({ ...query, ...change, page: 1 }).map(
                (spec) => spec.label,
              )
            }
            onApply={patch}
            onStateChange={setPanel}
          />
        ) : null}
        {!narrow ? <div aria-hidden='true' className='h-24' /> : null}
        <DetailDialog detail={detail} onClose={() => setDetail(null)} />
      </ListPage>
    </div>
  );
}
