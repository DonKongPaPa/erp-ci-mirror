import {
  ApiClientError,
  resolveListState,
} from '@nocobase/app-client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef, PaginationState } from '@tanstack/react-table';
import { useMemo, useState, type ReactElement } from 'react';

import { DataTable } from '#components/data-table';
import { useListData } from '#hooks/use-list-data';

/**
 * R-079 操作记录的通用展示组件。两个读端点回的是同一份 `OperationLog`，所以单据详情
 * 与全局查询共用这张表，只是入口路径和列显隐不同。
 *
 * 字段严格按服务端的 `operation-logs-schemas.ts`：只认这里列出的键，不猜没有回的值。
 * 403 / 404 时只给一句说明，不渲染任何记录内容；组件不提供改、删记录的入口。
 */
export interface OperationLogActor {
  readonly actorId: string;
  readonly actorName: string;
}

export interface OperationLogChange {
  readonly field: string;
  readonly before?: unknown;
  readonly after?: unknown;
  readonly changed?: true;
}

export interface OperationLogChangeSummary {
  readonly changed: readonly OperationLogChange[];
}

export interface OperationLog {
  readonly id: string;
  readonly at: string;
  readonly actor: OperationLogActor;
  readonly docType: string;
  readonly docId: string | null;
  readonly docNo: string | null;
  readonly action: string;
  readonly changeSummary: unknown;
  readonly reason: string | null;
  readonly requestId: string;
}

export interface OperationLogPage {
  readonly items: readonly OperationLog[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

/** `changeSummary` 只接受 `{ changed: [...] }`；形状不对就当没有明细，不自己造条目。 */
function changeEntries(value: unknown): readonly OperationLogChange[] {
  if (value === null || typeof value !== 'object' || !('changed' in value))
    return [];
  const changed = (value as { changed?: unknown }).changed;
  if (!Array.isArray(changed)) return [];
  return changed.filter(
    (entry): entry is OperationLogChange =>
      entry !== null &&
      typeof entry === 'object' &&
      'field' in entry &&
      typeof (entry as { field?: unknown }).field === 'string',
  );
}

/** 有值就照值显示；没有回的那一侧写破折号，不把它当成空串或 0。 */
function shownValue(value: unknown): string {
  if (value === undefined) return '—';
  if (value === null) return 'null';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

function ChangeCell({ value }: { readonly value: unknown }): ReactElement {
  const { t } = useTranslation();
  const entries = changeEntries(value);
  if (entries.length === 0)
    return <span className='text-muted-foreground'>—</span>;
  return (
    <ul className='flex min-w-0 flex-col gap-1'>
      {entries.map((entry) => {
        const hasBefore = Object.hasOwn(entry, 'before');
        const hasAfter = Object.hasOwn(entry, 'after');
        const before = hasBefore ? shownValue(entry.before) : '—';
        const after = hasAfter ? shownValue(entry.after) : '—';
        return (
          <li
            key={`${entry.field}:${before}:${after}`}
            className='wrap-anywhere'
          >
            <span className='font-medium'>{entry.field}</span>
            {hasBefore || hasAfter ? (
              <span>
                {': '}
                {before}
                {' → '}
                {after}
              </span>
            ) : (
              <span>{`: ${t('operationLog.changed')}`}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function formatAt(value: string, locale: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

export interface OperationLogListProps {
  /** 已经带好 page / pageSize / 筛选条件的接口路径（不含 `/api`）。 */
  readonly path: string;
  readonly paginationState: PaginationState;
  readonly onPaginationChange: (next: PaginationState) => void;
  readonly pageSizeOptions?: readonly number[];
  /** 全局查询页才显示单据类型与账号标识；单据详情只显示姓名。 */
  readonly showDocType?: boolean;
  readonly showActorId?: boolean;
  readonly filtered?: boolean;
  readonly onClearFilters?: () => void;
}

/** 一张操作记录表。服务器已经按 at 倒序排好，这里照回包顺序画，不再排序。 */
export function OperationLogList({
  path,
  paginationState,
  onPaginationChange,
  pageSizeOptions = [20, 50, 100],
  showDocType = false,
  showActorId = false,
  filtered = false,
  onClearFilters,
}: OperationLogListProps): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const list = useListData<OperationLogPage>(path, { keepPreviousData: true });
  const status =
    list.error instanceof ApiClientError ? list.error.status : undefined;
  const items = list.data?.items ?? [];
  const columns = useMemo<ColumnDef<OperationLog>[]>(() => {
    const cols: ColumnDef<OperationLog>[] = [
      {
        id: 'at',
        header: t('operationLog.fields.at'),
        cell: ({ row }) => formatAt(row.original.at, locale),
      },
      {
        id: 'actor',
        header: t('operationLog.fields.actor'),
        cell: ({ row }) =>
          showActorId ? (
            <span className='flex min-w-0 flex-col'>
              <span className='font-medium wrap-anywhere'>
                {row.original.actor.actorName}
              </span>
              <span className='text-muted-foreground wrap-anywhere'>
                {row.original.actor.actorId}
              </span>
            </span>
          ) : (
            <span className='wrap-anywhere'>
              {row.original.actor.actorName}
            </span>
          ),
      },
      {
        id: 'action',
        header: t('operationLog.fields.action'),
        cell: ({ row }) =>
          t(`operationLog.actions.${row.original.action}`, {
            defaultValue: row.original.action,
          }),
      },
      ...(showDocType
        ? [
            {
              id: 'docType',
              header: t('operationLog.fields.docType'),
              cell: ({ row }: { row: { original: OperationLog } }) =>
                row.original.docType,
            } satisfies ColumnDef<OperationLog>,
          ]
        : []),
      {
        id: 'docNo',
        header: t('operationLog.fields.docNo'),
        cell: ({ row }) => row.original.docNo ?? <span className='text-muted-foreground'>—</span>,
      },
      {
        id: 'changeSummary',
        header: t('operationLog.fields.changeSummary'),
        cell: ({ row }) => <ChangeCell value={row.original.changeSummary} />,
      },
      {
        id: 'reason',
        header: t('operationLog.fields.reason'),
        cell: ({ row }) => row.original.reason ?? <span className='text-muted-foreground'>—</span>,
      },
    ];
    return cols;
  }, [t, locale, showDocType, showActorId]);

  const listState = resolveListState(
    {
      data: list.data,
      error: list.error,
      isPending: list.loading && list.data === undefined,
    },
    items.length,
    filtered,
  );

  // 先授权后读内容：这两个状态码连一行记录都不画。
  if (status === 403 || status === 404) {
    return (
      <p role='alert' className='text-sm text-muted-foreground'>
        {t(status === 403 ? 'operationLog.forbidden' : 'operationLog.notFound')}
      </p>
    );
  }

  return (
    <DataTable<OperationLog>
      columns={columns}
      data={items}
      getRowId={(row) => row.id}
      manualPagination
      rowCount={list.data?.total ?? 0}
      paginationState={paginationState}
      onPaginationChange={(updater) => {
        const next =
          typeof updater === 'function' ? updater(paginationState) : updater;
        onPaginationChange(next);
      }}
      pageSizeOptions={pageSizeOptions}
      showSelectedCount={false}
      loading={list.loading}
      loadingIdentity={path}
      listState={listState}
      onRetry={list.reload}
      onClearFilters={onClearFilters}
      filtered={filtered}
      emptyMessage={t('operationLog.empty')}
    />
  );
}

/**
 * 单据详情里的「操作记录」页签内容：按这张单取数，服务端先按本单读动作授权。
 * `pageSize` 在 1–100 之间，与端点的入参约束一致。
 */
export function OperationLogPanel({
  docType,
  docId,
}: {
  readonly docType: string;
  readonly docId: string;
}): ReactElement {
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: 20,
  });
  const path = useMemo(() => {
    const query = new URLSearchParams({
      page: String(pagination.pageIndex + 1),
      pageSize: String(pagination.pageSize),
    });
    return `operation-logs/doc/${encodeURIComponent(docType)}/${encodeURIComponent(docId)}?${query.toString()}`;
  }, [docType, docId, pagination.pageIndex, pagination.pageSize]);

  return (
    <OperationLogList
      path={path}
      paginationState={pagination}
      onPaginationChange={setPagination}
      pageSizeOptions={[20, 50, 100]}
    />
  );
}
