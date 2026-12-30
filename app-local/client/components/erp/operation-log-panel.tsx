import {
  ApiClientError,
  listStateShowsData,
  resolveListState,
} from '@nocobase/app-client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import {
  getCoreRowModel,
  getFilteredRowModel,
  type PaginationState,
  useReactTable,
} from '@tanstack/react-table';
import { useMemo, useState, type ReactElement } from 'react';

import { dateTimeText } from '#lib/format';
import { DataTablePagination } from '#components/data-table';
import { ListFeedback, ListFeedbackActions } from '#components/list-feedback';
import { RefreshIndicator } from '#components/loading';
import { Timeline, TimelineItem } from '#components/ui/timeline';
import { useListData } from '#hooks/use-list-data';

import { ChangeCell } from './operation-log-change-cell.js';
import type {
  OperationLog,
  OperationLogPage,
} from './operation-log-shared.js';

export type {
  OperationLog,
  OperationLogActor,
  OperationLogChange,
  OperationLogChangeSummary,
  OperationLogPage,
} from './operation-log-shared.js';

/**
 * 单据详情里的「操作记录」页签：按这张单看前后变化，形态是时间线（F-140）。
 * 全局查询页是另一套表格，二者不再共用展示件。
 */
function formatAt(value: string, locale: string): string {
  return dateTimeText(value, locale);
}

/** 一条记录就是一个时间点：动作与操作人作标题，单据号、变更明细、原因作正文。 */
function LogItem({
  entry,
  locale,
}: {
  readonly entry: OperationLog;
  readonly locale: string;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <TimelineItem
      data-slot='operation-log-item'
      date={formatAt(entry.at, locale)}
      title={t(`operationLog.actions.${entry.action}`, {
        defaultValue: entry.action,
      })}
      description={
        <div className='flex min-w-0 flex-col gap-1'>
          <span className='font-medium'>{entry.actor.actorName}</span>
          <span className='wrap-anywhere'>
            {entry.docNo ?? <span className='text-muted-foreground'>—</span>}
          </span>
          <ChangeCell value={entry.changeSummary} />
          <span className='wrap-anywhere'>
            {entry.reason ?? <span className='text-muted-foreground'>—</span>}
          </span>
        </div>
      }
    />
  );
}

interface OperationLogListProps {
  /** 已经带好 page / pageSize 的接口路径（不含 `/api`）。 */
  readonly path: string;
  readonly paginationState: PaginationState;
  readonly onPaginationChange: (next: PaginationState) => void;
  readonly pageSizeOptions?: readonly number[];
}

/** 一条操作记录时间线。服务器已经按 at 倒序排好，这里照回包顺序画，不再排序。 */
function OperationLogList({
  path,
  paginationState,
  onPaginationChange,
  pageSizeOptions = [20, 50, 100],
}: OperationLogListProps): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const list = useListData<OperationLogPage>(path, { keepPreviousData: true });
  const status =
    list.error instanceof ApiClientError ? list.error.status : undefined;
  const items = list.data?.items ?? [];
  const listState = resolveListState(
    {
      data: list.data,
      error: list.error,
      isPending: list.loading && list.data === undefined,
    },
    items.length,
    false,
  );

  // 分页控件沿用 DataTable 的那一套，只是列表本体换成时间线。
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable<OperationLog>({
    data: [...items],
    columns: [],
    state: { pagination: paginationState },
    pageCount: Math.max(
      1,
      Math.ceil((list.data?.total ?? 0) / paginationState.pageSize),
    ),
    // 手动分页：数据换了不要自己把页号拨回第一页，否则翻页后会再读一次 page=1。
    autoResetPageIndex: false,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    onPaginationChange: (updater) => {
      const next =
        typeof updater === 'function' ? updater(paginationState) : updater;
      onPaginationChange(next);
    },
  });

  // 先授权后读内容：这两个状态码连一条记录都不画。
  if (status === 403 || status === 404) {
    return (
      <p role='alert' className='text-sm text-muted-foreground'>
        {t(status === 403 ? 'operationLog.forbidden' : 'operationLog.notFound')}
      </p>
    );
  }

  // keepPreviousData 时翻页请求期间旧记录仍在 items 里：别把它卸下再挂上，
  // 否则等待中的查询会拿到一个刚被移出文档的元素。
  const showRows =
    items.length > 0 &&
    (listStateShowsData(listState) || listState === 'loading');
  const showFeedback = !showRows || listState === 'refresh-failed';
  const hasStateActions =
    (listState === 'failed' || listState === 'refresh-failed') &&
    list.reload !== undefined;

  return (
    <div className='flex flex-col gap-4'>
      {hasStateActions ? (
        <div className='flex flex-wrap items-center gap-2'>
          <ListFeedbackActions
            state={listState}
            onRetry={list.reload}
            busy={Boolean(list.loading)}
          />
        </div>
      ) : null}
      {showFeedback ? (
        <div className='rounded-lg border'>
          <ListFeedback
            state={listState}
            identity={path}
            empty={t('operationLog.empty')}
          />
        </div>
      ) : null}
      {showRows ? (
        <div className='relative'>
          <RefreshIndicator
            pending={Boolean(list.loading && listState !== 'refresh-failed')}
            identity={path}
          />
          <Timeline size='sm'>
            {items.map((entry) => (
              <LogItem key={entry.id} entry={entry} locale={locale} />
            ))}
          </Timeline>
        </div>
      ) : null}
      {showRows ? (
        <div data-slot='operation-log-footer'>
          <DataTablePagination
            table={table}
            pageSizeOptions={pageSizeOptions}
            showSelectedCount={false}
            disabled={Boolean(list.loading)}
            countPending={false}
          />
        </div>
      ) : null}
    </div>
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
