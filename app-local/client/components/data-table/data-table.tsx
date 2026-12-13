import type { ListState } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { ListFeedback, ListFeedbackActions } from '#components/list-feedback';
import { RefreshIndicator } from '#components/loading';
import {
  type Cell,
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
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { useRouteTrail } from '../../routing/route-context.js';


import { DataTableFilterSheet, DataTableInlineFilters } from './filters.js';
import { DataTablePagination } from './pagination.js';
import { DataTableSortMenu } from './sort-menu.js';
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
  const subscribe = useCallback(
    (onChange: () => void) => {
      const media = phoneMedia();
      if (typeof media?.addEventListener !== 'function') return () => {};
      media.addEventListener('change', onChange);
      return () => media.removeEventListener('change', onChange);
    },
    [],
  );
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
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  // Many columns declare only an `id` and read `row.original` in their cell.
  const fallback = (row.original as Record<string, unknown>)[cell.column.id];
  return typeof fallback === 'string' || typeof fallback === 'number'
    ? String(fallback)
    : undefined;
}

/**
 * The card a list gets when it supplies no `renderCard`: the first column is
 * the title, and the rest are name/value pairs using each column's own cell
 * renderer, so badges, money and links stay what the desktop table shows. When
 * `onRowClick` is given the title becomes a real Button (keyboard reachable),
 * so the card itself stays a plain container and never nests a button inside a
 * button; otherwise the first column keeps its own link renderer. Row actions
 * are placed by `DataTableCard`.
 */
function defaultDataTableCard<TData>(
  row: Row<TData>,
  _card: DataTableCardParts,
  options: {
    readonly label: (column: Column<TData, unknown>) => ReactNode;
    readonly actionsColumnId: string | null;
    readonly selectionColumnId: string;
    readonly onRowClick?: (row: Row<TData>) => void;
  },
): ReactNode {
  const open = options.onRowClick;
  const cells = row
    .getVisibleCells()
    .filter(
      (cell) =>
        cell.column.id !== options.actionsColumnId &&
        cell.column.id !== options.selectionColumnId,
    );
  const selection = row
    .getVisibleCells()
    .find((cell) => cell.column.id === options.selectionColumnId);
  const label = options.label;
  const [title, ...rest] = cells;
  const text = title ? titleText(title, row) : undefined;
  return (
    <div
      data-slot='data-table-card-body'
      className='flex flex-col gap-2 rounded-lg border bg-card p-4 text-sm'
    >
      <div className='flex min-w-0 items-start gap-2'>
        {selection ? (
          <div className='flex min-h-[var(--tap-target)] min-w-[var(--tap-target)] shrink-0 items-center [&_button]:min-h-[var(--tap-target)] [&_button]:min-w-[var(--tap-target)] [&_input]:min-h-[var(--tap-target)] [&_input]:min-w-[var(--tap-target)]'>
            {flexRender(
              selection.column.columnDef.cell,
              selection.getContext(),
            )}
          </div>
        ) : null}
        <div className='flex min-w-0 flex-1 flex-col gap-2'>
          {title ? (
            <div className='flex min-w-0 flex-col gap-0.5'>
              <span
                data-slot='data-table-card-label'
                className='text-xs text-muted-foreground'
              >
                {label(title.column)}
              </span>
              {open ? (
                <Button
                  type='button'
                  variant='ghost'
                  size='sm'
                  className='min-h-[var(--tap-target)] min-w-[var(--tap-target)] justify-start px-0 font-medium hover:underline'
                  onClick={() => open(row)}
                >
                  {text ?? flexRender(title.column.columnDef.cell, title.getContext())}
                </Button>
              ) : (
                <div className='min-w-0 break-words'>
                  {flexRender(title.column.columnDef.cell, title.getContext())}
                </div>
              )}
            </div>
          ) : null}
          {rest.map((cell) => (
            <div key={cell.id} className='flex min-w-0 flex-col gap-0.5'>
              <span
                data-slot='data-table-card-label'
                className='text-xs text-muted-foreground'
              >
                {label(cell.column)}
              </span>
              <div className='min-w-0 break-words'>
                {flexRender(cell.column.columnDef.cell, cell.getContext())}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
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
  const current = [...trail].reverse().find((entry) => entry.route.breadcrumb?.title);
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
  const cardLabel = (column: Column<TData, unknown>): ReactNode =>
    headerLabels.get(column.id) ??
    textOfReactNode(getColumnLabel?.(column)) ??
    column.id;
  // A custom card decides its own contents, so it keeps owning its sort menu;
  // the default card derives labels from the columns it renders.
  const phoneSort = cards
    ? getColumnLabel ?? (renderCard === undefined ? cardLabel : undefined)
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
  const cardRenderer =
    renderCard ??
    ((row: Row<TData>, card: DataTableCardParts) =>
      defaultDataTableCard(row, card, {
        label: cardLabel,
        actionsColumnId,
        selectionColumnId,
        onRowClick,
      }));

  return (
    <div ref={setRoot} className={cn('flex flex-col gap-4', className)}>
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
            <DataTableFilterSheet count={filterCount}>
              {filters}
            </DataTableFilterSheet>
          ) : (
            <DataTableInlineFilters>{filters}</DataTableInlineFilters>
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
              className={cn('flex flex-col gap-2', showFeedback && 'mt-2')}
            >
              {rows.map((row) => (
                <DataTableCard
                  key={row.id}
                  row={row}
                  render={cardRenderer}
                  actionsColumnId={actionsColumnId}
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
                ? rows.map((row) => (
                    <Fragment key={row.id}>
                      <TableRow
                        data-state={row.getIsSelected() ? 'selected' : undefined}
                        className={onRowClick ? 'cursor-pointer' : undefined}
                        onClick={onRowClick ? () => onRowClick(row) : undefined}
                      >
                        {row.getVisibleCells().map((cell) => (
                          <TableCell
                            key={cell.id}
                            className={stickyClassName(cell.column, 'cell')}
                          >
                            {flexRender(
                              cell.column.columnDef.cell,
                              cell.getContext(),
                            )}
                          </TableCell>
                        ))}
                      </TableRow>
                      {renderExpandedRow !== undefined && expandedRowIds?.has(row.id) ? (
                        <TableRow data-slot='data-table-expanded-row'>
                          <TableCell colSpan={feedbackColumnCount} className='bg-muted/40'>
                            {renderExpandedRow(row)}
                          </TableCell>
                        </TableRow>
                      ) : null}
                    </Fragment>
                  ))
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
}: {
  readonly row: Row<TData>;
  readonly render: NonNullable<DataTableProps<TData>['renderCard']>;
  readonly actionsColumnId: string | null;
}): ReactElement {
  const cell =
    actionsColumnId === null
      ? undefined
      : row
          .getVisibleCells()
          .find((candidate) => candidate.column.id === actionsColumnId);
  // Phone tap targets are at least 32px (M8.1), even when the row's cell uses a smaller icon button.
  const actions = cell ? (
    <div
      data-slot='data-table-card-actions'
      className='flex shrink-0 items-center gap-1 [&_button]:min-h-[var(--tap-target)] [&_button]:min-w-[var(--tap-target)] [&_a]:min-h-[var(--tap-target)]'
    >
      {flexRender(cell.column.columnDef.cell, cell.getContext())}
    </div>
  ) : null;
  let placed = actions === null;
  const content = render(row, {
    get actions() {
      placed = true;
      return actions;
    },
  });
  return (
    <li
      data-slot='data-table-card'
      data-state={row.getIsSelected() ? 'selected' : undefined}
      className={placed ? undefined : 'relative [&>*:first-child]:pr-14'}
    >
      {content}
      {placed ? null : <div className='absolute top-2 right-2'>{actions}</div>}
    </li>
  );
}
