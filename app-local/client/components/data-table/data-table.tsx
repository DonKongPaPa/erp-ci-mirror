import type { ListState } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { ListFeedback, ListFeedbackActions } from '#components/list-feedback';
import { RefreshIndicator } from '#components/loading';
import {
  type Cell,
  type CellContext,
  type Column,
  type ColumnDef,
  type PaginationState,
  type OnChangeFn,
  type ColumnFiltersState,
  type Row,
  type RowData,
  type RowSelectionState,
  type SortingState,
  type Table as TableInstance,
  type VisibilityState,
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
} from '@tanstack/react-table';
import {
  Fragment,
  type ReactElement,
  type ReactNode,
  isValidElement,
  useEffect,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { useRouteTrail } from '../../routing/route-context.js';
import { RowActionCardContext } from '../row-action-card-context.js';

import { FilterFieldInline, FilterPanel } from '../erp/filter-panel.js';
import { DataTablePagination } from './pagination.js';
import { DataTableSortMenu } from './sort-menu.js';
import { RecordLink } from '#components/record-link';
import { RowLinkBlockProvider, useRowClickTarget } from '#components/row-link';
import { Button } from '#components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from '#components/ui/table';
import { cn } from 'cn';

declare module '@tanstack/react-table' {
  // A column declares which scroll edge to pin to with `meta: { sticky: 'left' | 'right' }`.
  // `stickyHeader: false` keeps the body cells pinned but lets the header scroll with the
  // table, for a wide list whose pinned header box would otherwise cover the header next to it.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData extends RowData, TValue> {
    readonly sticky?: 'left' | 'right';
    readonly stickyHeader?: boolean;
    /**
     * R-101 mobile card role for the default card. Omit it to let the card infer
     * title, status, counterparty, key number and remark from column ids/headers.
     * `'field'` keeps the column in the labelled field grid even when its id or
     * header looks like a key number (amount / qty / price).
     */
    readonly mobile?:
      | 'title'
      | 'status'
      | 'counterparty'
      | 'key'
      | 'remark'
      | 'hidden'
      | 'field';
    /**
     * R-101 phone-card marker for a display column. `'keep'` forces it onto the
     * card without taking a `cardMaxFields` slot and keeps it as a labeled
     * field even when its id/header resembles a summary role; `'drop'` hides it
     * from the card while the table keeps it. Both are ignored for an
     * interactive column.
     */
    readonly card?: 'keep' | 'drop';
    /**
     * R-101: visible label for the phone card when the column header renders a
     * component whose text cannot be read from the element tree; `''` leaves the
     * label off the card. Omit it to derive the label from the header.
     */
    readonly cardLabel?: string;
  }
}

/** The classes that pin one column to an edge of the table's horizontal scroll container. */
function stickyClassName<TData, TValue>(
  column: Column<TData, TValue>,
  part: 'header' | 'cell',
): string {
  const sticky = column.columnDef.meta?.sticky;
  if (part === 'header' && column.columnDef.meta?.stickyHeader === false)
    return '';
  if (sticky === 'left')
    return 'sticky left-0 z-10 bg-card shadow-[8px_0_12px_-10px_var(--border)]';
  if (sticky === 'right')
    return 'sticky right-0 z-10 bg-card shadow-[-8px_0_12px_-10px_var(--border)]';
  return '';
}

export interface DataTableProps<TData, TValue = unknown> {
  readonly columns: ColumnDef<TData, TValue>[];
  readonly data: readonly TData[];
  readonly manualPagination?: boolean;
  readonly rowCount?: number;
  readonly paginationState?: PaginationState;
  readonly onPaginationChange?: OnChangeFn<PaginationState>;
  readonly manualSorting?: boolean;
  readonly sortingState?: SortingState;
  readonly onSortingChange?: OnChangeFn<SortingState>;
  /**
   * Controlled column visibility, for lists that persist the choice outside
   * this component (for example in sessionStorage). Omit to keep the local state.
   */
  readonly columnVisibilityState?: VisibilityState;
  readonly onColumnVisibilityChange?: OnChangeFn<VisibilityState>;
  readonly showSelectedCount?: boolean;
  /**
   * The current request is in flight. With rows of the current query and permission scope this is a background
   * refresh: rows stay and a delayed refresh indicator appears. Without them the body shows the loading state.
   * Explicit false pauses loading feedback for an unresolved, inactive query; omitting it uses listState.
   */
  readonly loading?: boolean;
  /**
   * The current query's stable identity, such as its request path. When it
   * changes the loading and refresh feedback restart their display delay;
   * the table, its rows' geometry and its controls stay mounted.
   */
  readonly loadingIdentity?: unknown;
  readonly listState?: ListState;
  readonly onRetry?: () => void;
  readonly onClearFilters?: () => void;
  /**
   * The host's own search or filters are applied, such as `hasFilters` for a
   * list that filters through the URL. With `onClearFilters`, the toolbar then
   * shows "Clear filters" beside the page's controls while results are shown,
   * not only when nothing matched (mobile.md M4.2).
   */
  readonly filtered?: boolean;
  readonly emptyAction?: ReactNode;
  readonly className?: string;
  /**
   * The list's search box. It leads the toolbar row and takes its remaining width, on phones as on desktop
   * (mobile.md M4.1).
   */
  readonly search?: ReactNode;
  /**
   * The list's filters, each a `DataTableFilter` with its label. From the `md` breakpoint up they sit inline after
   * the search box; on a phone they collapse into one icon "Filters" button on the search row that opens a bottom
   * sheet, named and badged with `filterCount` (mobile.md M4.2). Do not also render filters in `toolbar`.
   */
  readonly filters?: ReactNode;
  /** How many of `filters` are applied, for the phone's "Filters · 2" name and badge. */
  readonly filterCount?: number;
  /**
   * A short note about the results, such as "37 repairs". It ends the toolbar row from the `md` breakpoint up and sits
   * above the pagination on a phone, so it never takes a row of its own above the first card (mobile.md M1.1).
   */
  readonly summary?: ReactNode;
  /**
   * The translated label of a sortable column, as its header shows it. With it, phone cards get the icon "Sort"
   * menu on the search row by themselves (`DataTableSortMenu`), offering the columns `sortableColumns` allows; do
   * not render another one in `toolbar`.
   */
  readonly getColumnLabel?: (column: Column<TData, unknown>) => ReactNode;
  /**
   * Rendered on the toolbar row after the search, filters and phone sort, and handed the table instance, for other
   * list controls such as `DataTableViewOptions`, an export, or bulk actions while rows are selected.
   */
  readonly toolbar?: (table: TableInstance<TData>) => ReactNode;
  /** Shown in the table body when no row survives filtering. */
  readonly emptyMessage?: ReactNode;
  /** Set to `false` to render every row and hide the pagination footer. */
  readonly pagination?: boolean;
  readonly pageSize?: number;
  readonly pageSizeOptions?: readonly number[];
  readonly getRowId?: (
    row: TData,
    index: number,
    parent?: Row<TData>,
  ) => string;
  readonly onRowClick?: (row: Row<TData>) => void;
  /**
   * R-101：返回该行的详情地址；不传或返回 `undefined` 的行不可点。桌面整行与
   * 手机默认卡片都整行/整卡可点，行内控件、菜单、勾选框、带
   * `data-row-link-ignore` 的区域与页面上选中的文字除外；Ctrl / ⌘ 点击与
   * 鼠标中键在新标签打开。
   */
  readonly rowLink?: (row: Row<TData>) => string | undefined;
  /**
   * Renders one row as a card when the list's container is narrower than the
   * `md` breakpoint (768px). When omitted, every visible column is rendered as
   * a name/value pair with its own cell renderer, so all lists get cards
   * without a per-page change. A host that needs a shorter card supplies this;
   * the same states, selection and pagination apply in both shapes. Sorting
   * has no column headers there: pass `getColumnLabel` for the card "Sort"
   * menu (the default card derives labels from string headers). A card opens
   * its record through its own link or button, or through `onRowClick` when
   * given, just as a table row does.
   *
   * The second argument holds the row's actions: the cell of the
   * `actionsColumnId` column, the same "…" menu the desktop row shows
   * (mobile.md M3.1). Place `card.actions` where the card's layout wants it;
   * a card that does not read it gets it in its top-right corner, so a card
   * never silently drops the row's actions.
   */
  readonly renderCard?: (
    row: Row<TData>,
    card: DataTableCardParts,
  ) => ReactNode;
  /**
   * The default phone card takes up to six pure display fields after the title,
   * status, counterparty/key and remark (R-101 §7). Interactive columns (controls,
   * links, buttons, tabindex elements or `data-card-keep`) and columns marked
   * `meta.card: 'keep'` never count against it; columns marked `'drop'` are left
   * off the card. A page whose columns are all short and should all stay on the
   * card passes a larger number, or `Infinity` for every field. Ignored when
   * `renderCard` is supplied.
   */
  readonly cardMaxFields?: number;
  /**
   * With `expandedRowIds`, a table row whose id is in the set renders this content in an extra row directly below it.
   * The host owns the toggle; phones keep the card view and do not render expanded rows.
   */
  readonly renderExpandedRow?: (row: Row<TData>) => ReactNode;
  /** The row ids whose expanded content is open (see `renderExpandedRow`). */
  readonly expandedRowIds?: ReadonlySet<string>;
  /**
   * The id of the row actions column, `'actions'` by default, whose cell each
   * phone card shows as well (see `renderCard`). `null` leaves the cards
   * without it, for a list whose cards deliberately carry none (case (a), (b)
   * or (c) of mobile.md M3.1).
   */
  readonly actionsColumnId?: string | null;
  /**
   * The id of the row selection column, `'select'` by default. Cards have no
   * header row, so on phones its header (the "select all on this page"
   * checkbox the page defines, with its own permission, disabled and
   * indeterminate states) renders above the cards with a visible label.
   */
  readonly selectionColumnId?: string;
  /**
   * The column ids the URL and the endpoint accept for sorting, such as the
   * `sortColumns` given to `useTableUrlState`, which passes this on when its
   * result is spread into the table. Every other column then offers no sort,
   * in its header or in `DataTableSortMenu`, so no control writes a sort the
   * list would ignore. Omit it to keep each column's own `enableSorting`.
   */
  readonly sortableColumns?: readonly string[];
  /**
   * A second row under the toolbar, such as the filter panel a toolbar control expands. It sits below the toolbar row
   * and above the table, in the same column, so expanding filters moves nothing above them.
   */
  readonly filterPanel?: ReactNode;
  /**
   * A summary row under the table body, in the table's footer, such as a document's line totals: one row of cells
   * matching the columns. It shows only with rows.
   */
  readonly summaryRow?: ReactNode;
}

export interface DataTableCardParts {
  /** The row's actions cell, or `null` when the table has no visible actions column. */
  readonly actions: ReactNode;
}

/** The id TanStack Table gives a column definition. */
function columnId<TData, TValue>(
  column: ColumnDef<TData, TValue>,
): string | undefined {
  if (column.id) return column.id;
  if ('accessorKey' in column && typeof column.accessorKey === 'string')
    return column.accessorKey.replaceAll('.', '_');
  return typeof column.header === 'string' ? column.header : undefined;
}

/**
 * 单元格内容：固定包一层组件再调用列定义里的渲染函数（普通函数直接调用，类组件 / memo /
 * forwardRef 仍走 flexRender）。TanStack Table 8.21 的 flexRender 把每个函数都当组件类型
 * createElement，页面每次渲染重建内联 cell 闭包时 React 会卸掉整格，输入框失焦、逐字键入只留首字符。
 * 固定外层组件后类型不变，内层返回的元素按位置更新，输入框的 DOM 与焦点都保留；
 * 渲染函数里用到的 hooks 归各自的单元格实例。
 */
function isClassComponent(component: unknown): boolean {
  if (typeof component !== 'function') return false;
  const proto = (component as { prototype?: { isReactComponent?: unknown } })
    .prototype;
  return Boolean(proto?.isReactComponent);
}

function CellContent<TData>({
  cell,
}: {
  readonly cell: Cell<TData, unknown>;
}): ReactNode {
  const renderer = cell.column.columnDef.cell;
  if (renderer === undefined || renderer === null) return null;
  if (typeof renderer === 'function' && !isClassComponent(renderer))
    return (renderer as (context: CellContext<TData, unknown>) => ReactNode)(
      cell.getContext(),
    );
  return flexRender(renderer, cell.getContext());
}

function limitSorting<TData, TValue>(
  columns: readonly ColumnDef<TData, TValue>[],
  sortable: readonly string[],
): ColumnDef<TData, TValue>[] {
  return columns.map((column) => {
    const id = columnId(column);
    const limited = {
      ...column,
      enableSorting:
        column.enableSorting !== false &&
        id !== undefined &&
        sortable.includes(id),
    };
    return 'columns' in column && column.columns
      ? { ...limited, columns: limitSorting(column.columns, sortable) }
      : limited;
  });
}

/** Below the `md` breakpoint, the width `useIsMobile` and the sidebar also use. */
const PHONE_QUERY = '(max-width: 767px)';
/** Cards follow the list's own content box, so a wide window with an open sidebar still gets them. */
const CARD_WIDTH = 768;

function phoneMedia(): MediaQueryList | undefined {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function'
    ? window.matchMedia(PHONE_QUERY)
    : undefined;
}

/** Whether the viewport is phone-sized, read on the first render so a phone never flashes the table. */
function useIsPhone(): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    const media = phoneMedia();
    if (typeof media?.addEventListener !== 'function') return () => {};
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return useSyncExternalStore(
    subscribe,
    () => phoneMedia()?.matches === true,
    () => false,
  );
}

/**
 * Measure the list's own container instead of relying on the window alone: an
 * expanded sidebar or a split pane makes the list narrow on a wide screen.
 * An unknown width (SSR, jsdom) keeps the table until the observer reports.
 */
function useNarrowContainer(): [
  (element: HTMLDivElement | null) => void,
  boolean,
] {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState<number>();
  useEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const measured = entries?.[0]?.contentRect.width;
      if (typeof measured === 'number') setWidth(measured);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, width !== undefined && width > 0 && width < CARD_WIDTH];
}

/**
 * Read the visible text out of a header definition (a string, or the element a
 * header renderer returns) without rendering its sort button into the card.
 * This is the same translated text the desktop table shows.
 */
function textOfReactNode(node: ReactNode): string | undefined {
  if (typeof node === 'string') return node;
  if (typeof node === 'number') return String(node);
  if (Array.isArray(node)) {
    for (const child of node as readonly ReactNode[]) {
      const text = textOfReactNode(child);
      if (text) return text;
    }
    return undefined;
  }
  if (isValidElement(node)) {
    const props = node.props as Record<string, unknown>;
    for (const key of ['title', 'aria-label', 'label']) {
      const value = props[key];
      if (typeof value === 'string' && value) return value;
    }
    return textOfReactNode(props.children as ReactNode);
  }
  return undefined;
}

/** The first column's plain value, used as the card title when a Button opens the record. */
function titleText<TData>(
  cell: Cell<TData, unknown>,
  row: Row<TData>,
): string | undefined {
  const value = cell.getValue();
  if (typeof value === 'string' || typeof value === 'number')
    return String(value);
  // Many columns declare only an `id` and read `row.original` in their cell.
  const fallback = (row.original as Record<string, unknown>)[cell.column.id];
  return typeof fallback === 'string' || typeof fallback === 'number'
    ? String(fallback)
    : undefined;
}

type MobileCardRole =
  'title' | 'status' | 'counterparty' | 'key' | 'remark' | 'hidden' | 'field';

function headerTextOf(node: ReactNode): string {
  if (typeof node === 'string') return node;
  if (typeof node === 'number') return String(node);
  if (Array.isArray(node))
    return (node as readonly ReactNode[]).map(headerTextOf).join(' ');
  if (isValidElement(node)) {
    const props = node.props as { readonly children?: ReactNode };
    return headerTextOf(props.children);
  }
  return '';
}

function mobileRoleOf<TData>(
  column: Column<TData, unknown>,
  index: number,
  label: string,
): MobileCardRole | 'date' | undefined {
  const explicit = column.columnDef.meta?.mobile;
  if (explicit !== undefined) return explicit;
  if (index === 0) return 'title';
  // `card: 'keep'` means a labeled field on the card, not a summary slot, even
  // when its id or header looks like a quantity/date/remark.
  if (column.columnDef.meta?.card === 'keep') return undefined;
  const key = `${column.id} ${label}`.toLowerCase();
  if (/remark|note|memo|备注|说明/u.test(key)) return 'remark';
  if (/status|state|状态|active|enabled/u.test(key)) return 'status';
  if (
    /partner|supplier|customer|warehouse|vendor|client|handler|buyer|salesperson|往来单位|供应商|客户|仓库/u.test(
      key,
    )
  )
    return 'counterparty';
  if (
    /amount|total|qty|quantity|price|balance|\bsum\b|金额|数量|合计|amount|total|qty|quantity|price/u.test(
      key,
    )
  )
    return 'key';
  if (/date|time|day|日期|时间/u.test(key)) return 'date';
  return undefined;
}

function isEmptyCellValue(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return true;
  if (typeof value === 'string' && value.trim() === '') return true;
  if (Array.isArray(value) && value.length === 0) return true;
  return false;
}

function cellIsEmpty<TData>(
  cell: Cell<TData, unknown>,
  row: Row<TData>,
): boolean {
  const value = cell.getValue();
  if (value !== undefined) return isEmptyCellValue(value);
  const original = row.original as Record<string, unknown> | null | undefined;
  if (original && cell.column.id in original)
    return isEmptyCellValue(original[cell.column.id]);
  return false;
}

/**
 * The card a list gets when it supplies no `renderCard`: R-101 §6 high-density
 * card — title and status on the first row (each with its column label), the
 * counterparty (or date) and the key number on the second, then a two-column
 * field grid (at most `cardMaxFields` fields, six by default), an optional
 * one-line remark, and the row actions in the top-right corner.
 * Empty values leave no label or placeholder behind and the rest of the grid
 * closes up. A column can name its role with `meta.mobile`; otherwise the role
 * is inferred from its id/header. A host that needs a different card still
 * supplies its own `renderCard`.
 */
interface DefaultDataTableCardOptions<TData> {
  readonly label: (column: Column<TData, unknown>) => ReactNode;
  readonly actionsColumnId: string | null;
  readonly selectionColumnId: string;
  readonly onRowClick?: (row: Row<TData>) => void;
  readonly rowLink?: (row: Row<TData>) => string | undefined;
  readonly cardMaxFields: number;
  readonly interactiveColumns: ReadonlySet<string>;
}

const EMPTY_INTERACTIVE_COLUMNS: ReadonlySet<string> = new Set();

/**
 * R-101：卡片上必须保留的交互内容。判定按渲染后的 DOM 做，因为输入框常常包在
 * 自定义组件里，看列的 `render` 返回什么看不出来。
 */
const CARD_INTERACTIVE_SELECTOR = [
  'input',
  'select',
  'textarea',
  'a',
  'button',
  '[role="button"]',
  '[tabindex]',
  '[data-card-keep]',
].join(',');

/**
 * R-101：首次挂载时先把每一列、每一行的格子渲染到隐藏的探针里，在绘制之前
 * 记下哪些列有交互内容（探针 + 同步重渲染，界面上不出现先少后多）。
 * 骨架行的格子不是真实渲染器，遇到骨架时先不判定，等真实行来了再判。
 */
function CardColumnProbe<TData>({
  rows,
  actionsColumnId,
  selectionColumnId,
  onDetected,
}: {
  readonly rows: readonly Row<TData>[];
  readonly actionsColumnId: string | null;
  readonly selectionColumnId: string;
  readonly onDetected: (columns: ReadonlySet<string>) => void;
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    if (root.querySelector('[data-slot="skeleton"]') !== null) return;
    const interactive = new Set<string>();
    for (const cell of root.querySelectorAll<HTMLElement>(
      '[data-card-probe-column]',
    )) {
      const id = cell.dataset.cardProbeColumn;
      if (
        id !== undefined &&
        cell.querySelector(CARD_INTERACTIVE_SELECTOR) !== null
      )
        interactive.add(id);
    }
    onDetected(interactive);
  }, [onDetected, rows]);
  return (
    <div ref={ref} hidden aria-hidden='true' data-slot='data-table-card-probe'>
      {rows.map((row) => (
        <div key={row.id}>
          {row
            .getVisibleCells()
            .filter(
              (cell) =>
                cell.column.id !== actionsColumnId &&
                cell.column.id !== selectionColumnId,
            )
            .map((cell) => (
              <div key={cell.id} data-card-probe-column={cell.column.id}>
                <CellContent cell={cell} />
              </div>
            ))}
        </div>
      ))}
    </div>
  );
}

function DefaultDataTableCard<TData>({
  row,
  card,
  options,
}: {
  readonly row: Row<TData>;
  readonly card: DataTableCardParts;
  readonly options: DefaultDataTableCardOptions<TData>;
}): ReactElement {
  const open = options.onRowClick;
  const skeletonRow =
    typeof row.original === 'object' &&
    row.original !== null &&
    'skeleton' in row.original;
  const link = skeletonRow ? undefined : options.rowLink?.(row);
  const fallback =
    !skeletonRow && options.rowLink === undefined && open
      ? () => open(row)
      : undefined;
  const target = useRowClickTarget(link, fallback);
  const titleRef = useRef<HTMLDivElement>(null);
  // Assume the title already renders a link until the mounted container proves otherwise, so the
  // first commit never adds an outer link that could nest around a child link (R-101).
  const [titleHasInnerLink, setTitleHasInnerLink] = useState(true);
  const isInteractive = (cell: Cell<TData, unknown>): boolean =>
    options.interactiveColumns.has(cell.column.id);
  const cells = row
    .getVisibleCells()
    .filter(
      (cell) =>
        cell.column.id !== options.actionsColumnId &&
        cell.column.id !== options.selectionColumnId &&
        !(cell.column.columnDef.meta?.card === 'drop' && !isInteractive(cell)),
    );
  const selection = row
    .getVisibleCells()
    .find((cell) => cell.column.id === options.selectionColumnId);
  const labelOf = (cell: Cell<TData, unknown>): string =>
    headerTextOf(options.label(cell.column));
  const roleOf = (
    cell: Cell<TData, unknown>,
    index: number,
  ): MobileCardRole | 'date' | undefined => {
    const role = mobileRoleOf(cell.column, index, labelOf(cell));
    // Interactive columns stay on the card as labeled fields; summary slots skip
    // empty cells, so only the title (always shown) keeps its role.
    if (isInteractive(cell) && role !== 'title' && role !== 'hidden')
      return undefined;
    return role;
  };
  const roles = cells.map((cell, index) => roleOf(cell, index));
  const cellHasContent = (cell: Cell<TData, unknown>): boolean =>
    isInteractive(cell) || !cellIsEmpty(cell, row);

  const pick = (
    predicate: (role: MobileCardRole | 'date' | undefined) => boolean,
  ) => {
    const index = roles.findIndex((role) => predicate(role));
    return index === -1 ? undefined : cells[index];
  };
  const pickAfter = (
    used: ReadonlySet<Cell<TData, unknown>>,
    predicate: (role: MobileCardRole | 'date' | undefined) => boolean,
  ) => {
    const index = cells.findIndex(
      (cell, position) =>
        !used.has(cell) && predicate(roles[position]) && cellHasContent(cell),
    );
    return index === -1 ? undefined : cells[index];
  };

  const titleCell = pick((role) => role === 'title') ?? cells[0];
  const used = new Set<Cell<TData, unknown>>();
  if (titleCell) used.add(titleCell);
  const statusCell = pickAfter(used, (role) => role === 'status');
  if (statusCell) used.add(statusCell);
  const counterpartyCell =
    pickAfter(used, (role) => role === 'counterparty') ??
    pickAfter(used, (role) => role === 'date');
  if (counterpartyCell) used.add(counterpartyCell);
  const keyCell = pickAfter(used, (role) => role === 'key');
  if (keyCell) used.add(keyCell);
  const remarkCell = pickAfter(used, (role) => role === 'remark');
  if (remarkCell) used.add(remarkCell);
  const fieldCandidates = cells.filter(
    (cell, index) =>
      !used.has(cell) &&
      roles[index] !== 'hidden' &&
      roles[index] !== 'title' &&
      roles[index] !== 'status' &&
      roles[index] !== 'counterparty' &&
      roles[index] !== 'key' &&
      roles[index] !== 'remark' &&
      roles[index] !== 'date',
  );
  // R-101：`cardMaxFields` only counts pure display columns; interactive columns
  // and `card: 'keep'` columns stay without taking a slot, and later display
  // columns are the ones cut.
  const fieldCells: Cell<TData, unknown>[] = [];
  let displaySlots = 0;
  for (const cell of fieldCandidates) {
    const marker = cell.column.columnDef.meta?.card;
    if (isInteractive(cell) || marker === 'keep') {
      fieldCells.push(cell);
      continue;
    }
    if (marker === 'drop') continue;
    if (displaySlots >= options.cardMaxFields) continue;
    displaySlots += 1;
    fieldCells.push(cell);
  }

  const rendered = (cell: Cell<TData, unknown>): ReactNode => (
    <CellContent cell={cell} />
  );
  const renderedTitle = (cell: Cell<TData, unknown>): ReactNode => (
    <CellContent cell={cell} />
  );
  const nonEmpty = (cell: Cell<TData, unknown> | undefined) =>
    cell && cellHasContent(cell) ? cell : undefined;
  const title = nonEmpty(titleCell);
  const status = nonEmpty(statusCell);
  const counterparty = nonEmpty(counterpartyCell);
  const key = nonEmpty(keyCell);
  const remark = nonEmpty(remarkCell);
  // 空值列省略的规则：普通列不画空值；标了 `card: 'keep'` 的列与交互列一样始终保留并带列名，
  // 表单卡与详情卡用同一条规则（`keep` 列即使值为空也显示标签，值由列自己的渲染给出「—」）。
  const fields = fieldCells.filter(
    (cell) =>
      cellHasContent(cell) || cell.column.columnDef.meta?.card === 'keep',
  );
  const titleContent = title ? renderedTitle(title) : null;
  const titleTextValue = title ? titleText(title, row) : undefined;
  const titleLinkLabel = title
    ? (titleTextValue ??
      textOfReactNode(options.label(title.column)) ??
      title.column.id)
    : '';
  useEffect(() => {
    if (!title || !link) return;
    const container = titleRef.current;
    if (!container) return;
    const check = () => {
      const hasInnerLink = container.querySelector('a') !== null;
      setTitleHasInnerLink((current) =>
        current === hasInnerLink ? current : hasInnerLink,
      );
    };
    check();
    const observer =
      typeof MutationObserver === 'undefined'
        ? undefined
        : new MutationObserver(check);
    observer?.observe(container, { childList: true, subtree: true });
    return () => observer?.disconnect();
  }, [title, link]);
  const actions = card.actions;
  const Card = skeletonRow ? 'div' : 'article';

  return (
    <Card
      data-slot='data-table-card-body'
      className={cn(
        'rounded-lg border border-border bg-card p-2.5 text-sm',
        target.clickable && 'cursor-pointer',
      )}
      {...(target.onClick
        ? { onClick: target.onClick, onAuxClick: target.onAuxClick }
        : {})}
    >
      <div className='flex min-w-0 items-start gap-1'>
        <div className='flex min-w-0 flex-1 flex-col gap-1'>
          <div className='flex min-h-[var(--card-action-target)] min-w-0 items-center gap-2'>
            {selection ? (
              <div
                data-row-link-ignore=''
                className='flex min-h-[var(--tap-target)] min-w-[var(--tap-target)] shrink-0 items-center [&_button]:min-h-[var(--tap-target)] [&_button]:min-w-[var(--tap-target)] [&_input]:min-h-[var(--tap-target)] [&_input]:min-w-[var(--tap-target)]'
              >
                <CellContent cell={selection} />
              </div>
            ) : null}
            <div className='flex min-w-0 flex-1 items-center gap-2'>
              {title ? (
                <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
                  <span
                    data-slot='data-table-card-label'
                    className='text-xs text-muted-foreground'
                  >
                    {options.label(title.column)}
                  </span>
                  {link ? (
                    <div className='relative min-w-0 flex-1 truncate font-semibold'>
                      <div ref={titleRef} className='min-w-0 truncate'>
                        {titleContent}
                      </div>
                      {titleHasInnerLink === false ? (
                        <RecordLink
                          to={link}
                          aria-label={titleLinkLabel}
                          className='absolute inset-0'
                        />
                      ) : null}
                    </div>
                  ) : open ? (
                    <Button
                      type='button'
                      variant='ghost'
                      size='sm'
                      className='min-h-[var(--card-action-target)] min-w-0 flex-1 justify-start px-0 text-left text-sm font-semibold hover:underline'
                      onClick={() => open(row)}
                    >
                      <span className='min-w-0 truncate'>
                        {titleTextValue ?? titleContent}
                      </span>
                    </Button>
                  ) : (
                    <div className='min-w-0 flex-1 truncate font-semibold'>
                      {titleContent}
                    </div>
                  )}
                </div>
              ) : null}
              {status ? (
                <div className='flex shrink-0 flex-col gap-0.5'>
                  <span
                    data-slot='data-table-card-label'
                    className='text-xs text-muted-foreground'
                  >
                    {options.label(status.column)}
                  </span>
                  {rendered(status)}
                </div>
              ) : null}
            </div>
          </div>
          {counterparty || key ? (
            <div className='flex min-w-0 items-baseline justify-between gap-2'>
              {counterparty ? (
                <span className='flex min-w-0 items-baseline gap-1'>
                  <span
                    data-slot='data-table-card-label'
                    className='shrink-0 text-xs leading-4 text-muted-foreground'
                  >
                    {options.label(counterparty.column)}
                  </span>
                  <span className='min-w-0 break-words text-xs text-muted-foreground'>
                    {rendered(counterparty)}
                  </span>
                </span>
              ) : (
                <span />
              )}
              {key ? (
                <span className='min-w-0 break-words text-right text-sm font-semibold tabular-nums'>
                  {rendered(key)}
                </span>
              ) : null}
            </div>
          ) : null}
          {fields.length > 0 || remark ? (
            <dl
              data-slot='data-table-card-grid'
              className='grid min-w-0 grid-cols-2 gap-x-3 gap-y-0.5'
            >
              {fields.map((cell) => {
                const label = options.label(cell.column);
                const hasLabel =
                  label !== '' && label !== null && label !== undefined;
                return (
                  <div
                    key={cell.id}
                    className='flex min-w-0 items-baseline justify-between gap-1'
                  >
                    {hasLabel ? (
                      <dt
                        data-slot='data-table-card-label'
                        className='shrink-0 text-xs leading-4 text-muted-foreground'
                      >
                        {label}
                      </dt>
                    ) : null}
                    <dd
                      className={cn(
                        'min-w-0 break-words text-sm leading-5',
                        !hasLabel && 'ml-auto',
                      )}
                    >
                      {rendered(cell)}
                    </dd>
                  </div>
                );
              })}
              {remark ? (
                <div className='col-span-2 truncate text-xs leading-4 text-muted-foreground'>
                  {rendered(remark)}
                </div>
              ) : null}
            </dl>
          ) : null}
        </div>
        {actions ? (
          <div className='-mt-1 flex shrink-0 items-start justify-end'>
            {actions}
          </div>
        ) : null}
      </div>
    </Card>
  );
}

/**
 * A table driven by TanStack Table with client-side sorting, filtering, column
 * visibility, row selection and pagination, composed from the shadcn `Table`
 * primitive the way the shadcn Data Table guide describes.
 *
 * Column definitions decide what each feature does: sort through
 * `DataTableColumnHeader`, filter from the `toolbar` with
 * `table.getColumn(id)?.setFilterValue(...)`, and select rows with a display
 * column that renders a `Checkbox`.
 */
export function DataTable<TData, TValue = unknown>({
  columns,
  data,
  className,
  toolbar,
  emptyMessage,
  pagination = true,
  pageSize = 10,
  pageSizeOptions,
  getRowId,
  onRowClick,
  rowLink,
  manualPagination = false,
  rowCount,
  paginationState,
  onPaginationChange,
  manualSorting = false,
  sortingState,
  onSortingChange,
  columnVisibilityState,
  onColumnVisibilityChange,
  showSelectedCount = true,
  loading,
  loadingIdentity,
  listState,
  onRetry,
  onClearFilters,
  filtered = false,
  emptyAction,
  search,
  filters,
  filterCount = 0,
  summary,
  getColumnLabel,
  renderCard,
  cardMaxFields = 6,
  renderExpandedRow,
  expandedRowIds,
  actionsColumnId = 'actions',
  selectionColumnId = 'select',
  sortableColumns,
  filterPanel,
  summaryRow,
}: DataTableProps<TData, TValue>): ReactElement {
  const { t } = useTranslation();
  const trail = useRouteTrail();
  const current = [...trail]
    .reverse()
    .find((entry) => entry.route.breadcrumb?.title);
  const pageTitle = current?.route.breadcrumb?.title;
  const tableLabel =
    current && pageTitle
      ? t(pageTitle, { ns: current.route.packageName, defaultValue: pageTitle })
      : document.title;
  const [setRoot, narrowContainer] = useNarrowContainer();
  // The viewport query keeps the first paint stable; the container catches what
  // it cannot see (an open sidebar, a split pane). Either one opts into cards.
  const phone = useIsPhone() || narrowContainer;
  const cards = phone;
  const tableData = useMemo(() => [...data], [data]);
  // Compare by content: hosts usually pass a new array literal on every render.
  const sortableKey = sortableColumns?.join('\u0000');
  const tableColumns = useMemo(
    () =>
      sortableKey === undefined
        ? columns
        : limitSorting(columns, sortableKey ? sortableKey.split('\u0000') : []),
    [columns, sortableKey],
  );
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  // R-101：默认卡片首次挂载时探针判定一次，之后整张表生存期内记住，不每次渲染重算。
  const [interactiveColumns, setInteractiveColumns] = useState<
    ReadonlySet<string> | undefined
  >(undefined);

  // TanStack Table hands back one mutable instance that the React Compiler
  // cannot memoize, so it skips compiling this component; the table is still
  // correct without it.
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: tableData,
    columns: tableColumns,
    manualPagination,
    // Controlled hosts own URL page resets and correction after writes.
    autoResetPageIndex: paginationState === undefined,
    rowCount,
    manualSorting,
    ...(onPaginationChange ? { onPaginationChange } : {}),
    getRowId,
    state: {
      sorting: sortingState ?? sorting,
      columnFilters,
      columnVisibility: columnVisibilityState ?? columnVisibility,
      rowSelection,
      ...(paginationState ? { pagination: paginationState } : {}),
    },
    initialState: { pagination: { pageSize } },
    onSortingChange: onSortingChange ?? setSorting,
    onColumnFiltersChange: setColumnFilters,
    onColumnVisibilityChange: onColumnVisibilityChange ?? setColumnVisibility,
    onRowSelectionChange: setRowSelection,
    getCoreRowModel: getCoreRowModel(),
    ...(!manualSorting ? { getSortedRowModel: getSortedRowModel() } : {}),
    getFilteredRowModel: getFilteredRowModel(),
    ...(pagination && !manualPagination
      ? { getPaginationRowModel: getPaginationRowModel() }
      : {}),
  });

  const rows = table.getRowModel().rows;
  // Read the same translated header text the table shows. Header renderers are
  // called only to read their text; their buttons are never put into the card.
  const headerLabels = new Map<string, string>();
  for (const group of table.getHeaderGroups())
    for (const header of group.headers) {
      if (headerLabels.has(header.column.id)) continue;
      const definition = header.column.columnDef.header;
      const node: ReactNode =
        typeof definition === 'function'
          ? (definition(header.getContext()) as ReactNode)
          : definition;
      const text = textOfReactNode(node);
      if (text) headerLabels.set(header.column.id, text);
    }
  const cardLabel = (column: Column<TData, unknown>): ReactNode => {
    const explicit = column.columnDef.meta?.cardLabel;
    if (explicit !== undefined) return explicit;
    return (
      headerLabels.get(column.id) ??
      textOfReactNode(getColumnLabel?.(column)) ??
      column.id
    );
  };
  // A custom card decides its own contents, so it keeps owning its sort menu;
  // the default card derives labels from the columns it renders.
  const phoneSort = cards
    ? (getColumnLabel ?? (renderCard === undefined ? cardLabel : undefined))
    : undefined;
  const selectionHeader = cards
    ? table
        .getHeaderGroups()
        .at(-1)
        ?.headers.find(
          (header) =>
            header.column.id === selectionColumnId &&
            header.column.getIsVisible(),
        )
    : undefined;
  const requestedState =
    (listState === 'ready' && rows.length === 0
      ? columnFilters.length > 0
        ? 'no-results'
        : 'empty'
      : listState) ??
    (loading && data.length === 0
      ? 'loading'
      : rows.length
        ? 'ready'
        : columnFilters.length
          ? 'no-results'
          : 'empty');
  const state =
    (requestedState === 'empty' || requestedState === 'no-results') &&
    ((manualPagination && columnFilters.length === 0 && (rowCount ?? 0) > 0) ||
      (!manualPagination && table.getPrePaginationRowModel().rows.length > 0))
      ? 'loading'
      : requestedState;
  const clearFilters = () => {
    table.resetColumnFilters();
    table.setPageIndex(0);
    onClearFilters?.();
  };
  // The host's applied search or filters keep "Clear filters" beside its controls while rows show.
  const clearsWithResults = filtered && onClearFilters !== undefined;
  const hasStateActions =
    (state === 'no-results' &&
      (columnFilters.length > 0 || onClearFilters !== undefined)) ||
    (clearsWithResults &&
      state !== 'forbidden' &&
      state !== 'unauthenticated') ||
    ((state === 'failed' || state === 'refresh-failed') &&
      onRetry !== undefined) ||
    state === 'unauthenticated';
  const showRows =
    rows.length > 0 && (state === 'ready' || state === 'refresh-failed');
  const showFeedback = !showRows || state === 'refresh-failed';
  const interactiveForCard = interactiveColumns ?? EMPTY_INTERACTIVE_COLUMNS;
  const needsCardProbe =
    showRows &&
    cards &&
    renderCard === undefined &&
    interactiveColumns === undefined;
  const feedbackColumnCount = Math.max(1, table.getVisibleLeafColumns().length);
  const showPagination =
    pagination &&
    (state === 'ready' || (state === 'refresh-failed' && rows.length > 0));
  // A new query hides the previous rows at once; keep their body and footer
  // geometry while it loads so the page below does not jump.
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const cardListRef = useRef<HTMLUListElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const [reserved, setReserved] = useState<{
    readonly body: number;
    readonly footer: number;
  }>();
  if (!showRows && state !== 'loading' && reserved !== undefined)
    setReserved(undefined);
  useEffect(() => {
    const body = bodyRef.current ?? cardListRef.current;
    if (!showRows || !body || typeof ResizeObserver === 'undefined') return;
    const footer = footerRef.current;
    const observer = new ResizeObserver(() => {
      const next = {
        body: body.offsetHeight,
        footer: footer?.offsetHeight ?? 0,
      };
      setReserved((old) =>
        old?.body === next.body && old.footer === next.footer ? old : next,
      );
    });
    observer.observe(body);
    if (footer) observer.observe(footer);
    return () => observer.disconnect();
  }, [showRows, showPagination, cards]);
  const reserving = state === 'loading' && reserved !== undefined;
  const cardRenderer = renderCard;

  return (
    <div ref={setRoot} className={cn('flex min-w-0 flex-col gap-4', className)}>
      {toolbar ||
      hasStateActions ||
      search !== undefined ||
      filters !== undefined ||
      summary != null ||
      phoneSort ? (
        // One row on every width (mobile.md M4.1): the search box takes the remaining width, then the filters (or the
        // phone's Filters button) and the phone's Sort button. Only transient actions such as Clear wrap below.
        <div
          data-slot='data-table-toolbar'
          className='flex flex-wrap items-center gap-2 [&_button]:min-h-[var(--tap-target-desktop)] [&_a]:min-h-[var(--tap-target-desktop)] max-md:[&_button]:min-h-[var(--tap-target)] max-md:[&_a]:min-h-[var(--tap-target)]'
        >
          {search !== undefined ? (
            <div className='flex min-w-0 flex-1 basis-40 md:max-w-sm'>
              {search}
            </div>
          ) : null}
          {filters === undefined ? null : phone ? (
            <FilterPanel
              iconOnly
              narrow
              count={filterCount}
              onClear={clearFilters}
            >
              {filters}
            </FilterPanel>
          ) : (
            <FilterFieldInline>{filters}</FilterFieldInline>
          )}
          {phoneSort ? (
            <DataTableSortMenu
              table={table}
              compact
              getColumnLabel={phoneSort}
            />
          ) : null}
          {toolbar?.(table)}
          {summary != null ? (
            <span
              data-slot='data-table-summary'
              className='ml-auto hidden text-sm text-muted-foreground md:inline'
            >
              {summary}
            </span>
          ) : null}
          <ListFeedbackActions
            state={state}
            onClear={
              columnFilters.length > 0 || onClearFilters
                ? clearFilters
                : undefined
            }
            filtered={clearsWithResults}
            onRetry={onRetry}
            busy={loading}
          />
        </div>
      ) : null}
      {filterPanel != null ? (
        <div data-slot='data-table-filter-panel'>{filterPanel}</div>
      ) : null}
      {cards ? (
        <div className='relative'>
          <RefreshIndicator
            pending={Boolean(loading && showRows && state !== 'refresh-failed')}
            identity={loadingIdentity}
          />
          {showFeedback ? (
            <div
              className='rounded-lg border'
              style={
                reserving && reserved.body > 0
                  ? { height: reserved.body }
                  : undefined
              }
            >
              {state !== 'loading' || loading !== false ? (
                <ListFeedback
                  state={state}
                  identity={loadingIdentity}
                  empty={emptyMessage}
                  emptyAction={emptyAction}
                />
              ) : null}
            </div>
          ) : null}
          {needsCardProbe ? (
            <CardColumnProbe
              rows={rows}
              actionsColumnId={actionsColumnId}
              selectionColumnId={selectionColumnId}
              onDetected={setInteractiveColumns}
            />
          ) : null}
          {showRows && selectionHeader ? (
            // Select all on this page stays available without the table header (mobile.md M3.2).
            <label
              data-slot='data-table-card-select-all'
              className='mb-2 flex items-center gap-3 rounded-lg border px-4 py-2 text-sm'
            >
              {flexRender(
                selectionHeader.column.columnDef.header,
                selectionHeader.getContext(),
              )}
              {/* Visible and clickable, but not read out: the header checkbox carries its own name, and a label's text
                  would be added to it (Base UI names a checkbox by its enclosing label), reading it twice. */}
              <span aria-hidden='true'>
                {t('dataTable.selectPage', {
                  defaultValue: 'Select all on this page',
                })}
              </span>
            </label>
          ) : null}
          {showRows ? (
            <ul
              ref={cardListRef}
              aria-busy={loading}
              className={cn('flex flex-col gap-3', showFeedback && 'mt-2')}
            >
              {rows.map((row) => (
                <DataTableCard
                  key={row.id}
                  row={row}
                  render={cardRenderer}
                  actionsColumnId={actionsColumnId}
                  defaultCard={
                    cardRenderer === undefined
                      ? {
                          label: cardLabel,
                          actionsColumnId,
                          selectionColumnId,
                          onRowClick,
                          rowLink,
                          cardMaxFields,
                          interactiveColumns: interactiveForCard,
                        }
                      : undefined
                  }
                />
              ))}
            </ul>
          ) : null}
          {/* On a phone the summary keeps its cells as a stacked card under the cards, never a second wide table. */}
          {summaryRow != null && showRows ? (
            <Table
              data-slot='data-table-summary-card'
              className='rounded-lg border bg-muted/50'
            >
              <TableBody>
                <TableRow>{summaryRow}</TableRow>
              </TableBody>
            </Table>
          ) : null}
        </div>
      ) : (
        <div className='relative overflow-hidden rounded-lg border'>
          {/* A retry after a refresh failure is announced by its own toolbar button. */}
          <RefreshIndicator
            pending={Boolean(loading && showRows && state !== 'refresh-failed')}
            identity={loadingIdentity}
          />
          {/* Only retained rows are busy; a loading body owns its own busy region and status. */}
          <Table aria-busy={loading && showRows} aria-label={tableLabel}>
            <TableHeader>
              {table.getHeaderGroups().map((headerGroup) => (
                <TableRow key={headerGroup.id}>
                  {headerGroup.headers.map((header) => (
                    <TableHead
                      key={header.id}
                      colSpan={header.colSpan}
                      className={stickyClassName(header.column, 'header')}
                      aria-sort={
                        header.column.getCanSort()
                          ? header.column.getIsSorted() === 'asc'
                            ? 'ascending'
                            : header.column.getIsSorted() === 'desc'
                              ? 'descending'
                              : 'none'
                          : undefined
                      }
                    >
                      {header.isPlaceholder
                        ? null
                        : flexRender(
                            header.column.columnDef.header,
                            header.getContext(),
                          )}
                    </TableHead>
                  ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody ref={bodyRef}>
              {showFeedback ? (
                <TableRow>
                  <TableCell
                    colSpan={feedbackColumnCount}
                    className='p-0'
                    style={
                      reserving && reserved.body > 0
                        ? { height: reserved.body }
                        : undefined
                    }
                  >
                    {/* Readiness may stay unresolved while the parent query is paused. */}
                    {state !== 'loading' || loading !== false ? (
                      <ListFeedback
                        state={state}
                        identity={loadingIdentity}
                        empty={emptyMessage}
                        emptyAction={emptyAction}
                      />
                    ) : null}
                  </TableCell>
                </TableRow>
              ) : null}
              {showRows
                ? rows.map((row) => {
                    const link = rowLink?.(row);
                    const fallback =
                      rowLink === undefined && onRowClick
                        ? () => onRowClick(row)
                        : undefined;
                    return (
                      <Fragment key={row.id}>
                        <DataTableRow row={row} link={link} fallback={fallback}>
                          {row.getVisibleCells().map((cell) => (
                            <TableCell
                              key={cell.id}
                              className={stickyClassName(cell.column, 'cell')}
                              data-row-link-ignore={
                                cell.column.id === actionsColumnId ||
                                cell.column.id === selectionColumnId
                                  ? ''
                                  : undefined
                              }
                            >
                              <CellContent cell={cell} />
                            </TableCell>
                          ))}
                        </DataTableRow>
                        {renderExpandedRow !== undefined &&
                        expandedRowIds?.has(row.id) ? (
                          <TableRow data-slot='data-table-expanded-row'>
                            <TableCell
                              colSpan={feedbackColumnCount}
                              className='bg-muted/40'
                            >
                              {renderExpandedRow(row)}
                            </TableCell>
                          </TableRow>
                        ) : null}
                      </Fragment>
                    );
                  })
                : null}
            </TableBody>
            {summaryRow != null && showRows ? (
              <TableFooter>
                <TableRow>{summaryRow}</TableRow>
              </TableFooter>
            ) : null}
          </Table>
        </div>
      )}
      {summary != null && showRows ? (
        <p className='text-sm text-muted-foreground md:hidden'>{summary}</p>
      ) : null}
      {showPagination || (pagination && reserving) ? (
        <div ref={footerRef} data-slot='data-table-footer'>
          <DataTablePagination
            table={table}
            pageSizeOptions={pageSizeOptions}
            showSelectedCount={showSelectedCount}
            disabled={loading || !showPagination}
            countPending={!showPagination}
          />
        </div>
      ) : null}
    </div>
  );
}

/**
 * One phone card: the host's `renderCard` and the row's actions cell (mobile.md M3.1). Actions the card does not
 * place itself go to its top-right corner, with room kept for them so they never cover its text.
 */
function DataTableCard<TData>({
  row,
  render,
  actionsColumnId,
  defaultCard,
}: {
  readonly row: Row<TData>;
  readonly render: DataTableProps<TData>['renderCard'];
  readonly actionsColumnId: string | null;
  readonly defaultCard?: DefaultDataTableCardOptions<TData>;
}): ReactElement {
  const cell =
    actionsColumnId === null
      ? undefined
      : row
          .getVisibleCells()
          .find((candidate) => candidate.column.id === actionsColumnId);
  // Phone cards use 40px tap targets (R-101 §6), even when the row cell uses a smaller icon button.
  const actions = cell ? (
    <RowActionCardContext.Provider value>
      <div
        data-slot='data-table-card-actions'
        data-row-link-ignore=''
        className='flex min-h-[var(--card-action-target)] min-w-[var(--card-action-target)] shrink-0 items-center justify-end gap-1 [&_button]:min-h-[var(--card-action-target)] [&_button]:min-w-[var(--card-action-target)] [&_a]:min-h-[var(--card-action-target)]'
      >
        <CellContent cell={cell} />
      </div>
    </RowActionCardContext.Provider>
  ) : null;
  let placed = actions === null;
  let content: ReactNode = null;
  if (defaultCard) {
    placed = true;
    content = (
      <DefaultDataTableCard
        row={row}
        card={{ actions }}
        options={defaultCard}
      />
    );
  } else if (render) {
    content = render(row, {
      get actions() {
        placed = true;
        return actions;
      },
    });
  }
  return (
    <RowLinkBlockProvider>
      <li
        data-slot='data-table-card'
        data-state={row.getIsSelected() ? 'selected' : undefined}
        className={placed ? undefined : 'relative [&>*:first-child]:pr-14'}
      >
        {content}
        {placed ? null : (
          <div className='absolute top-2 right-2' data-row-link-ignore=''>
            {actions}
          </div>
        )}
      </li>
    </RowLinkBlockProvider>
  );
}

/** One desktop row: clickable when it has a rowLink (or the existing onRowClick). */
function DataTableRow<TData>(props: {
  readonly row: Row<TData>;
  readonly link?: string;
  readonly fallback?: () => void;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <RowLinkBlockProvider>
      <DataTableRowBody {...props} />
    </RowLinkBlockProvider>
  );
}

function DataTableRowBody<TData>({
  row,
  link,
  fallback,
  children,
}: {
  readonly row: Row<TData>;
  readonly link?: string;
  readonly fallback?: () => void;
  readonly children: ReactNode;
}): ReactElement {
  const target = useRowClickTarget(link, fallback);
  return (
    <TableRow
      data-state={row.getIsSelected() ? 'selected' : undefined}
      className={target.clickable ? 'cursor-pointer' : undefined}
      {...(target.onClick
        ? { onClick: target.onClick, onAuxClick: target.onAuxClick }
        : {})}
    >
      {children}
    </TableRow>
  );
}
