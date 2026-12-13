import { useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import { format } from 'date-fns';
import { CalendarDaysIcon, PlusIcon, XIcon } from 'lucide-react';
import {
  createContext,
  useContext,
  useMemo,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';

import { DataTable } from '#components/data-table';
import { parseFieldDate } from '#components/erp/date';
import { DateField } from '#components/erp/date-field';
import { DetailSection } from '#components/erp/detail';
import { ItemPickerDialog, type ItemOption } from '#components/erp/item-picker-dialog';
import type { FieldErrors } from '#components/erp/form-dialog';
import { NumberField } from '#components/erp/number-field';
import type { OptionChoice } from '#components/erp/options';
import { TaxRateField } from '#components/erp/tax-rate-field';
import { Button } from '#components/ui/button';
import { Calendar } from '#components/ui/calendar';
import { Input } from '#components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '#components/ui/popover';
import {
  categoryPathName,
  unitName,
  useItemDictionaries,
  type ItemDictionaries,
} from '../items/dictionaries.js';
import { ItemImageThumb } from '../items/item-media.js';

import { CellField } from './fields.js';
import type { LineDraft } from './model.js';
import type { Item } from './reference.js';

/**
 * 新建与编辑里的明细表（《基座ERP前端设计》2.4）：整张表能填，能加行、删行（删的是没保存的行）。
 * 同一张单里同一个物料只能出现一行；选了物料就带出单位。
 *
 * 波 0 加片：交期、税率、两套单价与行备注在这里录入；未税金额、税额、价税合计由服务端算，
 * 页面不在前端另算一套 —— 保存后到详情读服务端回的金额。
 *
 * 格子里的控件是输入框：格子组件定义在模块这一层、身份不变，最新的值与回调从上下文里取。
 * 写在渲染函数里的格子每次输入都会换一个组件，输入框被重装、焦点丢失、第二个字打不进去。
 */
interface EditorContextValue {
  readonly formId: string;
  readonly errors: FieldErrors;
  readonly itemsById: ReadonlyMap<string, Item>;
  readonly dictionaries: ItemDictionaries | undefined;
  readonly taxRateChoices: readonly OptionChoice[];
  readonly disabled: boolean;
  readonly lines: readonly LineDraft[];
  readonly onChange: (key: string, patch: Readonly<Partial<LineDraft>>) => void;
  readonly onRemove: (key: string) => void;
  readonly onOpenItemPicker: (key: string) => void;
  readonly onItemPicked: (item: ItemOption) => void;
}

const EditorContext = createContext<EditorContextValue | null>(null);

function useEditor(): EditorContextValue {
  const value = useContext(EditorContext);
  if (!value)
    throw new Error('Line cells must be rendered inside LinesEditor.');
  return value;
}

type Line = { readonly line: LineDraft; readonly index: number };

function TextCell({
  line,
  field,
  label,
  error,
}: Line & {
  readonly field: keyof LineDraft;
  readonly label: string;
  readonly error?: string;
}): ReactElement {
  const { formId, disabled, onChange } = useEditor();
  const numeric =
    field === 'qty' ||
    field === 'baseQty' ||
    field === 'price' ||
    field === 'taxRate' ||
    field === 'taxExcludedPrice';
  return (
    <CellField invalid={Boolean(error)} error={error}>
      <Input
        id={`${formId}-${field}-${line.key}`}
        inputMode={numeric ? 'decimal' : 'text'}
        autoComplete='off'
        aria-label={label}
        aria-invalid={error ? true : undefined}
        disabled={disabled}
        value={String(line[field] ?? '')}
        onChange={(event) => onChange(line.key, { [field]: event.target.value })}
      />
    </CellField>
  );
}

type NumericLineField = 'qty' | 'baseQty' | 'price' | 'taxExcludedPrice';

/** 数量、单价、税率走共享数字框：下限/步长/小数位照服务端列，负号与超精度在输入层挡住。 */
function NumberCell({
  line,
  field,
  label,
  error,
  precision,
  unit,
  max,
  rangeError,
}: Line & {
  readonly field: NumericLineField;
  readonly label: string;
  readonly error?: string;
  readonly precision: number;
  readonly unit?: string;
  readonly max?: number;
  readonly rangeError?: string;
}): ReactElement {
  const { formId, disabled, onChange } = useEditor();
  return (
    <CellField invalid={Boolean(error)} error={error}>
      <NumberField
        id={`${formId}-${field}-${line.key}`}
        label={label}
        value={String(line[field] ?? '')}
        onChange={(value) => onChange(line.key, { [field]: value })}
        min={0}
        max={max}
        step={1}
        precision={precision}
        unit={unit}
        rangeError={rangeError}
        disabled={disabled}
      />
    </CellField>
  );
}

/** 税率走档位下拉（可手输）：选项来自 tax_rate 字典的 rate，默认 13% 由页面按字典填好。 */
function TaxRateCell({
  line,
  index,
  error,
}: Line & {
  readonly error?: string;
}): ReactElement {
  const { formId, disabled, onChange, taxRateChoices } = useEditor();
  const { t } = useTranslation();
  return (
    <CellField invalid={Boolean(error)}>
      <TaxRateField
        id={`${formId}-taxRate-${line.key}`}
        label={t('orderDocs.fields.taxRateInLine', { row: index + 1 })}
        value={String(line.taxRate ?? '')}
        onChange={(value) => onChange(line.key, { taxRate: value })}
        choices={taxRateChoices}
        rangeError={t('orderDocs.errors.taxRateInvalid')}
        disabled={disabled}
      />
    </CellField>
  );
}

/** 行内交付日期与列头的批量填写用同一个 DateField，值仍是 YYYY-MM-DD。 */
function DateCell({
  line,
  index,
  error,
}: Line & {
  readonly error?: string;
}): ReactElement {
  const { formId, disabled, onChange } = useEditor();
  const { t } = useTranslation();
  return (
    <CellField invalid={Boolean(error)} error={error}>
      <DateField
        id={`${formId}-deliveryDate-${line.key}`}
        ariaLabel={t('orderDocs.fields.deliveryDateInLine', { row: index + 1 })}
        value={line.deliveryDate}
        onChange={(next) => onChange(line.key, { deliveryDate: next })}
        disabled={disabled}
      />
    </CellField>
  );
}

/** 数量带行内物料的单位，两套单价带货币符号（拿不到就不显示）；税率另走 TaxRateCell。 */
const numberFieldCell = (
  field: NumericLineField,
  name: string,
  precision: number,
  options: {
    readonly max?: number;
    readonly percent?: boolean;
    readonly itemUnit?: boolean;
    readonly money?: boolean;
    readonly rangeKeyError?: string;
  } = {},
) =>
  function Cell(context: CellContext<LineDraft, unknown>): ReactElement {
    const cell = line(context);
    const { errors, itemsById, dictionaries } = useEditor();
    const { t } = useTranslation();
    const unitCode = options.itemUnit
      ? itemsById.get(cell.line.itemId)?.unitCode
      : undefined;
    const unit = options.percent
      ? '%'
      : options.money
        ? '¥'
        : unitCode
          ? unitName(dictionaries, unitCode)
          : undefined;
    return (
      <NumberCell
        {...cell}
        field={field}
        label={t(`orderDocs.fields.${name}InLine`, { row: cell.index + 1 })}
        error={errors[`${field}-${cell.line.key}`]}
        precision={precision}
        unit={unit}
        max={options.max}
        rangeError={
          options.rangeKeyError ? t(options.rangeKeyError) : undefined
        }
      />
    );
  };

function ItemLineCell({ line, index }: Line): ReactElement {
  const { formId, itemsById, errors, disabled, onOpenItemPicker } = useEditor();
  const { t } = useTranslation();
  const error = errors[`item-${line.key}`];
  const item = itemsById.get(line.itemId);
  const label = item ? `${item.code} ${item.name}` : t('orderDocs.form.choose');
  return (
    <div className='flex min-w-56 flex-col gap-1'>
      <CellField invalid={Boolean(error)} error={error}>
        <Button
          type='button'
          id={`${formId}-item-${line.key}`}
          variant='outline'
          size='sm'
          className='min-w-48 justify-start text-left'
          aria-label={t('orderDocs.fields.itemInLine', { row: index + 1 })}
          aria-haspopup='dialog'
          disabled={disabled}
          onClick={() => onOpenItemPicker(line.key)}
        >
          <span className='min-w-0 truncate'>{label}</span>
        </Button>
      </CellField>
    </div>
  );
}

function UnitLineCell({ line }: { readonly line: LineDraft }): ReactElement {
  const { itemsById, dictionaries } = useEditor();
  const code = itemsById.get(line.itemId)?.unitCode;
  return (
    <>
      {code ? unitName(dictionaries, code) : (
        <span className='text-muted-foreground'>—</span>
      )}
    </>
  );
}

/** RS-SAL-005：物品首图只读缩略图；没有图片（或没有 items.view 取不到物品）时格子为空。 */
function ItemImageLineCell({ line, index }: Line): ReactElement | null {
  const { itemsById } = useEditor();
  const { t } = useTranslation();
  const fileId = itemsById.get(line.itemId)?.itemImageFileId;
  return fileId ? (
    <ItemImageThumb
      fileId={fileId}
      name={t('orderDocs.fields.imageInLine', { row: index + 1 })}
    />
  ) : null;
}

type ItemAttrField = 'brand' | 'manufacturerModel' | 'englishName' | 'barcode';

/** RS-SAL-005：物品主档的只读属性，选中物料时带出、换物料后跟着变；没有值时画「—」。 */
function ItemAttrLineCell({
  line,
  field,
}: {
  readonly line: LineDraft;
  readonly field: ItemAttrField;
}): ReactElement {
  const { itemsById } = useEditor();
  const value = itemsById.get(line.itemId)?.[field];
  return value ? <>{value}</> : <span className='text-muted-foreground'>—</span>;
}

/** 类目显示从根到它自己的一条路径；字典里没有层级数据时退回类目名或编码。 */
function CategoryLineCell({ line }: { readonly line: LineDraft }): ReactElement {
  const { itemsById, dictionaries } = useEditor();
  const path = categoryPathName(
    dictionaries,
    itemsById.get(line.itemId)?.categoryCode ?? null,
  );
  return path ? <>{path}</> : <span className='text-muted-foreground'>—</span>;
}

const itemAttrCell = (field: ItemAttrField) =>
  function Cell(context: CellContext<LineDraft, unknown>): ReactElement {
    return <ItemAttrLineCell line={context.row.original} field={field} />;
  };

const categoryColumnCell = (
  context: CellContext<LineDraft, unknown>,
): ReactElement => <CategoryLineCell line={context.row.original} />;

function RemoveLineCell({ line, index }: Line): ReactElement {
  const { disabled, onRemove } = useEditor();
  const { t } = useTranslation();
  return (
    <div className='flex justify-end'>
      <Button
        variant='ghost'
        size='icon-sm'
        disabled={disabled}
        aria-label={t('orderDocs.actions.removeLine', { row: index + 1 })}
        onClick={() => onRemove(line.key)}
      >
        <XIcon aria-hidden='true' />
      </Button>
    </div>
  );
}

function RemoveHeader(): ReactElement {
  const { t } = useTranslation();
  return <span className='sr-only'>{t('orderDocs.fields.lines')}</span>;
}

const line = ({ row }: CellContext<LineDraft, unknown>): Line => ({
  line: row.original,
  index: row.index,
});

const TaxRateColumnCell = (
  context: CellContext<LineDraft, unknown>,
): ReactElement => {
  const cell = line(context);
  const { errors } = useEditor();
  return <TaxRateCell {...cell} error={errors[`taxRate-${cell.line.key}`]} />;
};

const DeliveryDateColumnCell = (
  context: CellContext<LineDraft, unknown>,
): ReactElement => {
  const cell = line(context);
  const { errors } = useEditor();
  return <DateCell {...cell} error={errors[`deliveryDate-${cell.line.key}`]} />;
};

/** 格子的身份不变：表格重新渲染时控件不会被重装。 */
const CELLS = {
  index: ({ row }: CellContext<LineDraft, unknown>): ReactElement => (
    <span className='text-muted-foreground tabular-nums'>{row.index + 1}</span>
  ),
  item: (context: CellContext<LineDraft, unknown>): ReactElement => (
    <ItemLineCell {...line(context)} />
  ),
  unit: (context: CellContext<LineDraft, unknown>): ReactElement => (
    <UnitLineCell line={context.row.original} />
  ),
  image: (context: CellContext<LineDraft, unknown>): ReactElement | null => (
    <ItemImageLineCell {...line(context)} />
  ),
  brand: itemAttrCell('brand'),
  manufacturerModel: itemAttrCell('manufacturerModel'),
  englishName: itemAttrCell('englishName'),
  category: categoryColumnCell,
  barcode: itemAttrCell('barcode'),
  qty: numberFieldCell('qty', 'qty', 4, { itemUnit: true }),
  unitRelation: (context: CellContext<LineDraft, unknown>): ReactElement => (
    <TextLineCell {...line(context)} field='unitRelation' name='unitRelation' />
  ),
  baseQty: numberFieldCell('baseQty', 'baseQty', 4, { itemUnit: true }),
  auxUnit: (context: CellContext<LineDraft, unknown>): ReactElement => (
    <TextLineCell {...line(context)} field='auxUnit' name='auxUnit' />
  ),
  price: numberFieldCell('price', 'price', 4, { money: true }),
  taxExcludedPrice: numberFieldCell('taxExcludedPrice', 'taxExcludedPrice', 4, { money: true }),
  taxRate: TaxRateColumnCell,
  deliveryDate: DeliveryDateColumnCell,
  note: (context: CellContext<LineDraft, unknown>): ReactElement => {
    const value = line(context);
    return <NoteCell {...value} />;
  },
  remove: (context: CellContext<LineDraft, unknown>): ReactElement => (
    <RemoveLineCell {...line(context)} />
  ),
} satisfies Record<string, ColumnDef<LineDraft>['cell']>;

function NoteCell({ line, index }: Line): ReactElement {
  const { errors } = useEditor();
  const { t } = useTranslation();
  return (
    <TextCell
      line={line}
      index={index}
      field='note'
      label={t('orderDocs.fields.noteInLine', { row: index + 1 })}
      error={errors[`note-${line.key}`]}
    />
  );
}

/** RS-SAL-005：单位关系与辅助单位是文本快照，只记录，不参与数量与金额。 */
function TextLineCell({
  line,
  index,
  field,
  name,
}: Line & {
  readonly field: 'unitRelation' | 'auxUnit';
  readonly name: string;
}): ReactElement {
  const { errors } = useEditor();
  const { t } = useTranslation();
  return (
    <TextCell
      line={line}
      index={index}
      field={field}
      label={t(`orderDocs.fields.${name}InLine`, { row: index + 1 })}
      error={errors[`${field}-${line.key}`]}
    />
  );
}

const REMOVE_HEADER = (): ReactElement => <RemoveHeader />;

/**
 * R-021 条目 8：列头「一键填充」——选一天写到所有行，清空则把所有行恢复为空。
 * 只改行的交付日期；头上的最迟交期由服务端派生。
 *
 * 2026-12-04 用户反馈：它原来是一个和行内输入框长得一样的文本框，看不出是「批量」。
 * 现在改成写明动作的按钮 + 日历弹层：列头写「批量填」、行内是日期输入框，
 * 两者靠形态区分，不靠一句提示解释。一键填充的能力与值不变。
 */
function DeliveryDateHeader(): ReactElement {
  const { t } = useTranslation();
  const { lines, disabled, onChange } = useEditor();
  const [value, setValue] = useState('');
  const [open, setOpen] = useState(false);
  const apply = (next: string): void => {
    setValue(next);
    for (const line of lines) onChange(line.key, { deliveryDate: next });
  };
  return (
    <div className='flex min-w-36 flex-col gap-1'>
      <span>{t('orderDocs.fields.deliveryDate')}</span>
      {disabled ? null : (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            render={
              <Button
                type='button'
                variant='outline'
                size='sm'
                className='min-w-36 justify-start'
                aria-label={t('orderDocs.fields.fillDeliveryDate')}
              />
            }
          >
            <span className='min-w-0 truncate'>
              {t('orderDocs.actions.fillDeliveryDate')}
              {value ? ` · ${value}` : ''}
            </span>
            <CalendarDaysIcon className='size-4' aria-hidden='true' />
          </PopoverTrigger>
          <PopoverContent align='start' className='w-auto p-0'>
            <Calendar
              mode='single'
              selected={parseFieldDate(value)}
              defaultMonth={parseFieldDate(value)}
              onSelect={(day) => {
                if (!day) return;
                apply(format(day, 'yyyy-MM-dd'));
                setOpen(false);
              }}
            />
            <div className='flex justify-end border-t border-border p-2'>
              <Button
                type='button'
                variant='ghost'
                size='sm'
                onClick={() => {
                  apply('');
                  setOpen(false);
                }}
              >
                {t('datePicker.clear')}
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}

export function LinesEditor({
  formId,
  lines,
  errors,
  items,
  taxRateChoices,
  disabled,
  onAdd,
  onChange,
  onRemove,
  onItemPicked,
  importControls,
  showImageColumn,
}: {
  readonly formId: string;
  readonly lines: readonly LineDraft[];
  readonly errors: FieldErrors;
  readonly items: readonly Item[] | undefined;
  readonly taxRateChoices: readonly OptionChoice[];
  readonly disabled: boolean;
  readonly onAdd: () => void;
  readonly onChange: (key: string, patch: Readonly<Partial<LineDraft>>) => void;
  readonly onRemove: (key: string) => void;
  readonly onItemPicked?: (item: ItemOption) => void;
  /** RS-SAL-007 / RS-PUR-017：「批量导入」与「下载模板」；新建页才传。 */
  readonly importControls?: ReactNode;
  /**
   * RS-SAL-005 / RS-PUR-015 / RS-SAL-029：「图片」列只复刻在销售订单明细。
   * 采购清单（复刻功能语义清单 :134）与报价清单（:103「少图片列」）都不含图片列。
   */
  readonly showImageColumn: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const dictionaries = useItemDictionaries(true);
  const [pickingItemKey, setPickingItemKey] = useState('');
  const itemsById = useMemo(
    () => new Map((items ?? []).map((item) => [item.id, item] as const)),
    [items],
  );
  const knownItem = pickingItemKey
    ? itemsById.get(lines.find((row) => row.key === pickingItemKey)?.itemId ?? '')
    : undefined;
  const columns = useMemo<ColumnDef<LineDraft>[]>(
    () => [
      { id: 'index', header: '#', cell: CELLS.index },
      { id: 'item', header: t('orderDocs.fields.item'), cell: CELLS.item },
      { id: 'unit', header: t('orderDocs.fields.unit'), cell: CELLS.unit },
      // RS-SAL-005：图片列只读展示物品首图，随选中的物料更新；采购与报价不画。
      ...(showImageColumn
        ? [
            {
              id: 'image',
              header: t('orderDocs.fields.image'),
              cell: CELLS.image,
            },
          ]
        : []),
      // RS-SAL-005：五列物品主档属性只读展示，随选中的物料更新。
      { id: 'brand', header: t('orderDocs.fields.brand'), cell: CELLS.brand },
      {
        id: 'manufacturerModel',
        header: t('orderDocs.fields.manufacturerModel'),
        cell: CELLS.manufacturerModel,
      },
      {
        id: 'englishName',
        header: t('orderDocs.fields.englishName'),
        cell: CELLS.englishName,
      },
      {
        id: 'category',
        header: t('orderDocs.fields.category'),
        cell: CELLS.category,
      },
      { id: 'barcode', header: t('orderDocs.fields.barcode'), cell: CELLS.barcode },
      { id: 'qty', header: t('orderDocs.fields.qty'), cell: CELLS.qty },
      {
        id: 'unitRelation',
        header: t('orderDocs.fields.unitRelation'),
        cell: CELLS.unitRelation,
      },
      { id: 'baseQty', header: t('orderDocs.fields.baseQty'), cell: CELLS.baseQty },
      { id: 'auxUnit', header: t('orderDocs.fields.auxUnit'), cell: CELLS.auxUnit },
      { id: 'price', header: t('orderDocs.fields.price'), cell: CELLS.price },
      {
        id: 'taxExcludedPrice',
        header: t('orderDocs.fields.taxExcludedPrice'),
        cell: CELLS.taxExcludedPrice,
      },
      { id: 'taxRate', header: t('orderDocs.fields.taxRate'), cell: CELLS.taxRate },
      {
        id: 'deliveryDate',
        header: () => <DeliveryDateHeader />,
        cell: CELLS.deliveryDate,
      },
      { id: 'note', header: t('erp.fields.note'), cell: CELLS.note },
      { id: 'remove', header: REMOVE_HEADER, cell: CELLS.remove },
    ],
    [t, showImageColumn],
  );

  const stopEnter = (event: KeyboardEvent<HTMLElement>): void => {
    // 明细里按回车是「填完了这一格」，不是「保存」：保存只走页头的按钮。
    if (event.key === 'Enter') event.preventDefault();
  };

  const pickItem = (item: ItemOption): void => {
    const key = pickingItemKey;
    setPickingItemKey('');
    if (key) {
      onChange(key, { itemId: item.id });
      onItemPicked?.(item);
    }
  };

  return (
    <EditorContext.Provider
      value={{
        formId,
        errors,
        itemsById,
        dictionaries: dictionaries.data,
        taxRateChoices,
        disabled,
        lines,
        onChange,
        onRemove,
        onOpenItemPicker: setPickingItemKey,
        onItemPicked: pickItem,
      }}
    >
      <DetailSection
        title={
          <span className='flex items-baseline gap-3'>
            {t('orderDocs.fields.lines')}
            <span className='text-sm font-normal text-muted-foreground tabular-nums'>
              {t('orderDocs.fields.lineCount', { count: lines.length })}
            </span>
          </span>
        }
        actions={
          <div className='flex flex-wrap items-center gap-2'>
            {importControls}
            <Button size='sm' variant='outline' disabled={disabled} onClick={onAdd}>
              <PlusIcon aria-hidden='true' />
              {t('orderDocs.actions.addLine')}
            </Button>
          </div>
        }
      >
        <div onKeyDownCapture={stopEnter}>
          <DataTable<LineDraft>
            columns={columns}
            data={lines}
            getRowId={(row) => row.key}
            pagination={false}
            showSelectedCount={false}
            sortableColumns={[]}
            emptyMessage={t('orderDocs.form.linesEmpty')}
          />
        </div>
        {errors.lines ? (
          <p role='alert' className='text-sm text-destructive'>
            {errors.lines}
          </p>
        ) : null}
        <p className='text-sm text-muted-foreground'>
          {t('orderDocs.form.linesHint')}
        </p>
        {lines.some(
          (row) => itemsById.get(row.itemId)?.status === 'inactive',
        ) ? (
          <p role='status' className='text-sm text-muted-foreground'>
            {t('items.form.inactive')}
          </p>
        ) : null}
      </DetailSection>
      <ItemPickerDialog
        open={pickingItemKey !== ''}
        onOpenChange={(next) => {
          if (!next) setPickingItemKey('');
        }}
        known={
          knownItem
            ? {
                id: knownItem.id,
                code: knownItem.code,
                name: knownItem.name,
                spec: knownItem.spec,
                unit: knownItem.unitCode,
              }
            : null
        }
        onPick={pickItem}
      />
    </EditorContext.Provider>
  );
}
