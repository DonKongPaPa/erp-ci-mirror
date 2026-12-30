/**
 * 共享模态数据选择器外壳（R-120 ①⑧）：Dialog + 筛选条 + 左表 + 右栏详情 + 「选择」。
 *
 * 搜索与分页由调用方传入 fetchPage(query, signal) 走服务端，不在浏览器里预读全量选项；
 * 传 rows / loading / error 时按受控数据渲染（给不接服务端的简单调用方）。
 * 仓库、项目、物料、往来单位共用这一层，不为每个字段再写一份弹窗。
 */
import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef, PaginationState } from '@tanstack/react-table';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';

import { DataTable } from '#components/data-table';
import { FeedbackForm } from '#components/feedback-form';
import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import { Input } from '#components/ui/input';

import { errorText } from './messages.js';

export interface DataSelectColumn<T> {
  readonly id: string;
  readonly header: string;
  readonly cell: (row: T) => ReactNode;
}

/** 服务端搜索与分页的查询：页码从 1 数。 */
export interface DataSelectQuery {
  readonly q: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface DataSelectPage<T> {
  readonly items: readonly T[];
  readonly total: number;
}

export interface DataSelectDialogProps<T> {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description?: string;
  /** 筛选条里的额外筛选控件（搜索框由本组件提供）。 */
  readonly filters?: ReactNode;
  /** 受控数据：不给 fetchPage 时按这份 rows / loading / error 渲染。 */
  readonly rows?: readonly T[];
  readonly loading?: boolean;
  readonly error?: unknown;
  readonly columns: readonly DataSelectColumn<T>[];
  readonly getRowId: (row: T) => string;
  /** 右栏详情：选中一行后渲染的内容。 */
  readonly detail: (row: T) => ReactNode;
  readonly onPick: (row: T) => void;
  /** 指定哪些行可以被「选择」：旧停用项仍可点开看详情，但不能被重新选成当前值。 */
  readonly isRowPickable?: (row: T) => boolean;
  readonly emptyMessage: string;
  /** 服务端搜索与分页；传了它时本组件不读 useOptionPage 的全量缓存。 */
  readonly fetchPage?: (
    query: DataSelectQuery,
    signal: AbortSignal,
  ) => Promise<DataSelectPage<T>>;
  /** 搜索框的可访问名与占位文字；不传就不画搜索框（只有额外筛选条的调用方）。 */
  readonly searchLabel?: string;
  readonly pageSize?: number;
  readonly detailPlaceholder?: string;
}

export function DataSelectDialog<T>({
  open,
  onOpenChange,
  title,
  description,
  filters,
  rows: controlledRows,
  loading: controlledLoading,
  error: controlledError,
  columns,
  getRowId,
  detail,
  onPick,
  isRowPickable,
  emptyMessage,
  fetchPage,
  searchLabel,
  pageSize: pageSizeProp = 10,
  detailPlaceholder,
}: DataSelectDialogProps<T>): ReactElement {
  const { t } = useTranslation();
  const searchRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState('');
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: pageSizeProp,
  });
  const [refreshKey, setRefreshKey] = useState(0);
  const [selectedId, setSelectedId] = useState('');
  const [remote, setRemote] = useState<{
    readonly key: string;
    readonly rows: readonly T[];
    readonly total: number;
    readonly error?: unknown;
  }>();
  const remoteDriven = fetchPage !== undefined;
  const queryKey = `${q.trim()}\u0000${pagination.pageIndex}\u0000${pagination.pageSize}\u0000${refreshKey}`;

  useEffect(() => {
    if (!open || fetchPage === undefined) return;
    const controller = new AbortController();
    void fetchPage(
      {
        q: q.trim(),
        page: pagination.pageIndex + 1,
        pageSize: pagination.pageSize,
      },
      controller.signal,
    )
      .then((page) => {
        if (controller.signal.aborted) return;
        setRemote({
          key: queryKey,
          rows: page.items,
          total: page.total,
        });
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setRemote({ key: queryKey, rows: [], total: 0, error: cause });
      });
    return () => controller.abort();
  }, [open, fetchPage, q, pagination.pageIndex, pagination.pageSize, refreshKey, queryKey]);

  // 打开时焦点进入搜索框；没有搜索框的调用方落到筛选条的第一个输入框。
  useEffect(() => {
    if (!open) return;
    const target =
      searchRef.current ??
      bodyRef.current?.querySelector<HTMLElement>('input, [role="combobox"]');
    target?.focus();
  }, [open]);

  const currentRemote = remote !== undefined && remote.key === queryKey ? remote : undefined;
  const rows = remoteDriven
    ? (currentRemote?.rows ?? [])
    : (controlledRows ?? []);
  const loading = remoteDriven
    ? open && currentRemote === undefined
    : Boolean(controlledLoading);
  const error = remoteDriven ? currentRemote?.error : controlledError;
  const total = remoteDriven ? (currentRemote?.total ?? 0) : rows.length;
  const selected = rows.find((row) => getRowId(row) === selectedId);
  const pickable = (row: T): boolean => isRowPickable?.(row) ?? true;
  const selectedPickable = selected !== undefined && pickable(selected);
  const errorMessage = error === undefined ? undefined : errorText(error, t);

  const tableColumns = useMemo<ColumnDef<T>[]>(
    () =>
      columns.map((column) => ({
        id: column.id,
        header: column.header,
        cell: ({ row }) => column.cell(row.original),
      })),
    [columns],
  );

  const reset = (): void => {
    setQ('');
    setSelectedId('');
    setPagination((old) => ({ ...old, pageIndex: 0 }));
  };
  const close = (next: boolean): void => {
    if (!next) reset();
    onOpenChange(next);
  };
  const pick = (row: T): void => {
    onPick(row);
    close(false);
  };
  const pickSelectedOrFirst = (): void => {
    const target =
      selected === undefined
        ? rows.find((row) => pickable(row))
        : pickable(selected)
          ? selected
          : undefined;
    if (target !== undefined) pick(target);
  };

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (rows.length === 0) return;
      event.preventDefault();
      const current = rows.findIndex((row) => getRowId(row) === selectedId);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const nextIndex =
        current < 0
          ? step > 0
            ? 0
            : rows.length - 1
          : (current + step + rows.length) % rows.length;
      const next = rows[nextIndex];
      if (next !== undefined) setSelectedId(getRowId(next));
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      pickSelectedOrFirst();
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className='flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-6xl'>
        <DialogHeader className='shrink-0'>
          <DialogTitle>{title}</DialogTitle>
          {description ? (
            <DialogDescription>{description}</DialogDescription>
          ) : null}
        </DialogHeader>
        <div ref={bodyRef} className='-mx-6 min-h-0 flex-1 overflow-y-auto px-6'>
          <FeedbackForm
            onSubmit={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setRefreshKey((value) => value + 1);
            }}
            className='flex flex-wrap items-end gap-3'
          >
            {searchLabel !== undefined ? (
              <label className='flex min-w-48 flex-1 flex-col gap-1 text-sm'>
                <span className='sr-only'>{searchLabel}</span>
                <Input
                  ref={searchRef}
                  aria-label={searchLabel}
                  placeholder={searchLabel}
                  autoComplete='off'
                  value={q}
                  onChange={(event) => {
                    setQ(event.currentTarget.value);
                    setSelectedId('');
                    setPagination((old) => ({ ...old, pageIndex: 0 }));
                  }}
                  onKeyDown={onSearchKeyDown}
                />
              </label>
            ) : null}
            {filters}
          </FeedbackForm>
          {errorMessage !== undefined ? (
            <p role='alert' className='mt-3 text-sm text-destructive'>
              {errorMessage}
            </p>
          ) : null}
          <div className='mt-4 grid gap-4 md:grid-cols-[2fr_1fr]'>
            <div className='min-w-0'>
              <DataTable<T>
                columns={tableColumns}
                data={[...rows]}
                getRowId={getRowId}
                pagination
                manualPagination={remoteDriven}
                rowCount={remoteDriven ? total : undefined}
                paginationState={remoteDriven ? pagination : undefined}
                onPaginationChange={
                  remoteDriven
                    ? (updater) => {
                        setPagination((old) =>
                          typeof updater === 'function' ? updater(old) : updater,
                        );
                        setSelectedId('');
                      }
                    : undefined
                }
                pageSize={pagination.pageSize}
                onRowClick={(row) => setSelectedId(getRowId(row.original))}
                showSelectedCount={false}
                sortableColumns={[]}
                loading={loading}
                onRetry={
                  remoteDriven
                    ? () => setRefreshKey((value) => value + 1)
                    : undefined
                }
                emptyMessage={emptyMessage}
              />
            </div>
            <div
              data-slot='data-select-detail'
              className='min-w-0 rounded-lg border p-3 md:sticky md:top-0 md:self-start'
            >
              {selected !== undefined ? (
                detail(selected)
              ) : (
                <p className='text-sm text-muted-foreground'>
                  {detailPlaceholder ?? t('erp.partyPick.emptyDetail')}
                </p>
              )}
            </div>
          </div>
        </div>
        <DialogFooter className='shrink-0'>
          <Button variant='outline' onClick={() => close(false)}>
            {t('actions.cancel')}
          </Button>
          <Button
            disabled={!selectedPickable}
            onClick={() => {
              if (selected !== undefined && pickable(selected)) pick(selected);
            }}
          >
            {t('erp.partyPick.pick')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
