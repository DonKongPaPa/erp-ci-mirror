import { useTranslation } from '@nocobase/i18n/client';
import { cn } from 'cn';
import { ChevronDownIcon, FilterIcon, XIcon } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from 'react';

import { DatePicker } from '#components/date-picker';
import { Badge } from '#components/ui/badge';
import { Button } from '#components/ui/button';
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

import {
  ArchivePicker,
  type PickerChoice,
  type PickerLabels,
} from './archive-picker.js';
import { AmountField } from './amount-field.js';

const NARROW_QUERY = '(max-width: 767px)';

function narrowMedia(): MediaQueryList | undefined {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function'
    ? window.matchMedia(NARROW_QUERY)
    : undefined;
}

/** 与 DataTable 卡片、DatePicker 同一档断点：767px 以下走窄屏形态。 */
function useNarrowViewport(): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    const media = narrowMedia();
    if (typeof media?.addEventListener !== 'function') return () => {};
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return useSyncExternalStore(
    subscribe,
    () => narrowMedia()?.matches === true,
    () => false,
  );
}

/** Where a filter field renders: inline on a desktop toolbar row, or under a label in a panel/sheet. */
const FilterPlacementContext = createContext<'inline' | 'sheet'>('sheet');

export interface FilterFieldProps {
  /** The filter's visible label in a panel or sheet, such as "Status". */
  readonly label: ReactNode;
  /** The control, carrying its own accessible name for the inline row, where no label shows. */
  readonly children: ReactNode;
}

/**
 * One filter field. Inline it takes a compact slot of 11rem to 20rem; in a panel
 * or the phone sheet it sits at full width under its visible label. Only one of
 * the two is ever mounted, so a control may use fixed IDs.
 */
export function FilterField({
  label,
  children,
}: FilterFieldProps): ReactElement {
  const placement = useContext(FilterPlacementContext);
  if (placement === 'inline')
    return (
      <div
        data-slot='data-table-filter'
        className='max-w-xs min-w-44 shrink-0 *:max-w-full'
      >
        {children}
      </div>
    );
  return (
    <div
      data-slot='data-table-filter'
      className='flex flex-col gap-2 [&>*:last-child]:w-full'
    >
      <span className='text-sm font-medium'>{label}</span>
      {children}
    </div>
  );
}

/** The desktop row of fields, beside the search box. */
export function FilterFieldInline({
  children,
}: {
  readonly children: ReactNode;
}): ReactElement {
  return (
    <FilterPlacementContext.Provider value='inline'>
      {children}
    </FilterPlacementContext.Provider>
  );
}

/** A labelled section inside a filter panel. */
export function FilterSection({
  label,
  children,
}: {
  readonly label: ReactNode;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className='flex flex-col gap-1.5'>
      <span className='text-xs font-medium text-muted-foreground'>{label}</span>
      {children}
    </div>
  );
}

export interface FilterPanelProps {
  readonly children: ReactNode;
  /** 已生效的条件个数，显示在按钮角标上，与用户看到的 chip 一一对应。 */
  readonly count?: number;
  /** 面板底部的「清空」；不传时只显示「完成」。 */
  readonly onClear?: () => void;
  /** 按钮与面板的可见标题；默认「筛选」。 */
  readonly label?: ReactNode;
  /** 桌面按钮前显示的图标形态（DataTable 手机筛选沿用旧版的图标按钮）。 */
  readonly iconOnly?: boolean;
  /** 桌面按钮图标形态下的无障碍名称；有角标时由 `count` 拼出。 */
  readonly iconLabel?: string;
  readonly iconCountLabel?: (count: number) => string;
  readonly align?: 'start' | 'center' | 'end';
  readonly popoverClassName?: string;
  readonly bodyClassName?: string;
  readonly triggerTestId?: string;
  readonly badgeTestId?: string;
  readonly popoverTestId?: string;
  readonly sheetTestId?: string;
  readonly sheetBodyTestId?: string;
  /** Force the narrow Sheet even when the viewport is wider (container-width cards). */
  readonly narrow?: boolean;
}

/**
 * R-101 的筛选面板：桌面 Popover，`max-width: 767px` 底部 Sheet；两种形态的条件
 * 与行为完全一致，改动立即生效并写地址栏，收起后条件保留为 chip。底部按钮只负责
 * 清空与收起，没有「应用」。
 */
export function FilterPanel({
  children,
  count = 0,
  onClear,
  label,
  iconOnly = false,
  iconLabel,
  iconCountLabel,
  align = 'start',
  popoverClassName = 'w-88 gap-3',
  bodyClassName,
  triggerTestId,
  badgeTestId = 'filter-badge',
  popoverTestId = 'filter-popover',
  sheetTestId = 'filter-sheet',
  sheetBodyTestId = 'filter-sheet-body',
  narrow: forcedNarrow,
}: FilterPanelProps): ReactElement {
  const { t } = useTranslation();
  const detectedNarrow = useNarrowViewport();
  const narrow = forcedNarrow ?? detectedNarrow;
  const [open, setOpen] = useState(false);
  const titleText = iconOnly
    ? t('dataTable.filters', { defaultValue: 'Filters' })
    : (label ?? t('erp.list.filters'));
  const accessibleName = iconOnly
    ? count > 0
      ? (iconCountLabel?.(count) ??
        t('dataTable.filtersApplied', {
          count,
          defaultValue: 'Filters · {{count}}',
        }))
      : (iconLabel ?? t('dataTable.filters', { defaultValue: 'Filters' }))
    : undefined;
  const triggerButton = (
    <Button
      type='button'
      variant='outline'
      size={iconOnly ? 'icon' : 'default'}
      className={iconOnly ? 'relative shrink-0' : undefined}
      data-testid={triggerTestId}
      aria-label={accessibleName}
      aria-expanded={open}
    >
      {iconOnly ? (
        <FilterIcon aria-hidden='true' />
      ) : (
        <>
          {titleText}
          <ChevronDownIcon
            aria-hidden='true'
            className={open ? 'rotate-180' : undefined}
          />
        </>
      )}
      {count > 0 ? (
        iconOnly ? (
          <span
            aria-hidden='true'
            className='absolute -top-1.5 -right-1.5 flex size-4 items-center justify-center rounded-full bg-primary text-xs font-medium text-primary-foreground tabular-nums'
          >
            {count}
          </span>
        ) : (
          <Badge variant='secondary' data-testid={badgeTestId}>
            {count}
          </Badge>
        )
      ) : null}
    </Button>
  );
  const content = (
    <FilterPlacementContext.Provider value='sheet'>
      {children}
    </FilterPlacementContext.Provider>
  );
  const footer = (
    <>
      {onClear ? (
        <Button type='button' variant='outline' onClick={onClear}>
          {t('erp.list.clear')}
        </Button>
      ) : null}
      <Button type='button' onClick={() => setOpen(false)}>
        {t('erp.list.done')}
      </Button>
    </>
  );

  if (narrow)
    return (
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger render={triggerButton} />
        <SheetContent
          side='bottom'
          data-testid={sheetTestId}
          className='max-h-dvh gap-0'
        >
          <SheetHeader>
            <SheetTitle>{titleText}</SheetTitle>
          </SheetHeader>
          <div
            data-testid={sheetBodyTestId}
            className={cn(
              'flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-2',
              bodyClassName,
            )}
          >
            {content}
          </div>
          <SheetFooter className='flex-row justify-end border-t'>
            {footer}
          </SheetFooter>
        </SheetContent>
      </Sheet>
    );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={triggerButton} />
      <PopoverContent
        align={align}
        className={popoverClassName}
        data-testid={popoverTestId}
      >
        {content}
      </PopoverContent>
    </Popover>
  );
}

export interface FilterChip {
  readonly id: string;
  readonly label: string;
  readonly remove: () => void;
}

/** 已生效的筛选条件 chip：一个条件一枚，每枚可单独去掉，另有一条「清空」。 */
export function ActiveFilterChips({
  chips,
  onClear,
}: {
  readonly chips: readonly FilterChip[];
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
          aria-label={t('erp.list.removeFilter', { label: chip.label })}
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
        {t('erp.list.clear')}
      </Button>
    </div>
  );
}

export interface MultiFilterOption {
  readonly value: string;
  readonly label: ReactNode;
}

/** 多选筛选项：每个值一个 chip，选中多个取「或」；再点一次取消。 */
export function MultiFilter({
  id,
  label,
  value,
  options,
  onChange,
}: {
  readonly id?: string;
  readonly label?: ReactNode;
  readonly value: readonly string[];
  readonly options: readonly MultiFilterOption[];
  readonly onChange: (next: readonly string[]) => void;
}): ReactElement {
  const group = (
    <div className='flex flex-wrap gap-1.5'>
      {options.map((option) => {
        const pressed = value.includes(option.value);
        return (
          <Button
            key={option.value}
            type='button'
            size='sm'
            variant={pressed ? 'secondary' : 'outline'}
            aria-pressed={pressed}
            data-testid={id === undefined ? undefined : `${id}-${option.value}`}
            onClick={() =>
              onChange(
                pressed
                  ? value.filter((item) => item !== option.value)
                  : [...value, option.value],
              )
            }
          >
            {option.label}
          </Button>
        );
      })}
    </div>
  );
  if (label === undefined) return group;
  return <FilterSection label={label}>{group}</FilterSection>;
}

export interface ArchivePickerFilterProps {
  readonly id: string;
  readonly label: string;
  readonly values: readonly string[];
  readonly choices: readonly PickerChoice[];
  readonly unit: string;
  readonly onChange: (values: readonly string[]) => void;
  readonly narrow?: boolean;
  readonly onSearch?: (term: string) => void;
  readonly disabled?: boolean;
}

/** 筛选面板里的档案多选：本地或接口给出的 options 都通过 `choices` 传入。 */
export function ArchivePickerFilter({
  id,
  label,
  values,
  choices,
  unit,
  onChange,
  narrow,
  onSearch,
  disabled = false,
}: ArchivePickerFilterProps): ReactElement {
  const { t } = useTranslation();
  const detectedNarrow = useNarrowViewport();
  const narrowMode = narrow ?? detectedNarrow;
  const labels: PickerLabels = {
    all: t('erp.list.all'),
    selected: t('erp.archivePicker.selected'),
    unit,
    title: t('erp.archivePicker.title', { label }),
    description: t('erp.archivePicker.description'),
    searchPlaceholder: t('erp.archivePicker.searchPlaceholder'),
    selectedRegion: t('erp.archivePicker.selectedRegion'),
    noMatch: t('erp.archivePicker.noMatch'),
    clear: t('erp.archivePicker.clear'),
    confirm: t('erp.archivePicker.confirm'),
    remove: t('erp.archivePicker.remove'),
  };
  return (
    <FilterSection label={label}>
      <ArchivePicker
        id={id}
        label={label}
        values={values}
        choices={choices}
        labels={labels}
        narrow={narrowMode}
        onChange={onChange}
        onSearch={onSearch}
        disabled={disabled}
      />
    </FilterSection>
  );
}

export interface DateRangeFilterProps {
  readonly label: string;
  readonly from: string;
  readonly to: string;
  readonly onFrom: (value: string) => void;
  readonly onTo: (value: string) => void;
  readonly fromLabel?: string;
  readonly toLabel?: string;
  readonly fromTestId?: string;
  readonly toTestId?: string;
}

/** 日期区间：两个应用级 DatePicker（本地日历日），起止都含端点。 */
export function DateRangeFilter({
  label,
  from,
  to,
  onFrom,
  onTo,
  fromLabel,
  toLabel,
  fromTestId,
  toTestId,
}: DateRangeFilterProps): ReactElement {
  const { t } = useTranslation();
  const invalid = Boolean(from && to && from > to);
  return (
    <FilterSection label={label}>
      <div className='grid grid-cols-2 gap-2'>
        <DatePicker
          label={fromLabel ?? t('erp.list.dateFrom')}
          value={from}
          onChange={onFrom}
          testId={fromTestId}
        />
        <DatePicker
          label={toLabel ?? t('erp.list.dateTo')}
          value={to}
          onChange={onTo}
          testId={toTestId}
        />
      </div>
      {invalid ? (
        <p role='alert' className='text-xs text-destructive'>
          {t('erp.list.dateRangeInvalid')}
        </p>
      ) : null}
    </FilterSection>
  );
}

export interface RangeFilterProps {
  readonly label: string;
  readonly min: string;
  readonly max: string;
  readonly onMin: (value: string) => void;
  readonly onMax: (value: string) => void;
  readonly precision?: number;
  readonly minPlaceholder?: string;
  readonly maxPlaceholder?: string;
  readonly suffix?: string;
}

/** 数值区间：两个 AmountField，精度跟列定义；两端都含端点，只填一端是单边。 */
export function RangeFilter({
  label,
  min,
  max,
  onMin,
  onMax,
  precision = 2,
  minPlaceholder,
  maxPlaceholder,
  suffix,
}: RangeFilterProps): ReactElement {
  const { t } = useTranslation();
  const base = suffix ?? label;
  const minId = `${base}-min`;
  const maxId = `${base}-max`;
  const fromText = t('erp.list.rangeFrom');
  const toText = t('erp.list.rangeTo');
  return (
    <FilterSection label={label}>
      <div className='grid grid-cols-2 gap-2'>
        <div className='flex min-w-0 flex-col gap-1'>
          <Label
            htmlFor={minId}
            className='text-xs font-normal text-muted-foreground'
          >
            {fromText}
          </Label>
          <AmountField
            id={minId}
            label={`${label} ${fromText}`}
            value={min}
            onChange={onMin}
            precision={precision}
            placeholder={minPlaceholder}
          />
        </div>
        <div className='flex min-w-0 flex-col gap-1'>
          <Label
            htmlFor={maxId}
            className='text-xs font-normal text-muted-foreground'
          >
            {toText}
          </Label>
          <AmountField
            id={maxId}
            label={`${label} ${toText}`}
            value={max}
            onChange={onMax}
            precision={precision}
            placeholder={maxPlaceholder}
          />
        </div>
      </div>
    </FilterSection>
  );
}

/** 开关筛选：一行标签在左、Switch 在右。 */
export function SwitchFilter({
  id,
  label,
  checked,
  onChange,
}: {
  readonly id: string;
  readonly label: ReactNode;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}): ReactElement {
  return (
    <div className='flex items-center justify-between gap-2'>
      <Label htmlFor={id} className='font-normal'>
        {label}
      </Label>
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={(next) => onChange(next === true)}
      />
    </div>
  );
}
