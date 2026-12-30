import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import { useCallback, useMemo, type ReactElement } from 'react';
import { useLocation } from 'react-router';

import { DataTable, type DataTableCardParts } from '#components/data-table';
import {
  ListPage,
  ListSearch,
  ListTabs,
  ResultCount,
} from '#components/erp/list-page';
import {
  SKELETON_ROW_COUNT,
  skeletonColumns,
  skeletonRows,
} from '#components/erp/list-skeleton';
import { RecordCardShell } from '#components/erp/record-card';
import { RecordLink } from '#components/record-link';
import { Skeleton } from '#components/ui/skeleton';
import { StatusBadge } from '#components/status-badge';

import type { MineRow, TaskRow } from './client.js';
import {
  APPROVAL_RESOURCE,
  applicationItem,
  applicationLabel,
  formatTime,
  MINE_SCOPES,
  nodeLabel,
  recordStatusLabel,
  statusLabel,
  statusTone,
  TASK_SCOPES,
  workflowLabel,
} from './model.js';
import { useApprovalList } from './use-approval-list.js';

/**
 * 「我的审批」的手机卡片：首行是申请单链接加状态，事项（类型 · 金额）紧随其下，
 * 第二行节点与申请人 —— 审批人第一眼要看的「这是什么单、多少钱」不进折叠。
 */
function TaskCard({
  task,
  card,
  to,
  t,
  locale,
}: {
  readonly task: TaskRow;
  readonly card: DataTableCardParts;
  readonly to: { readonly pathname: string; readonly search: string };
  readonly t: (key: string, options?: Record<string, unknown>) => string;
  readonly locale: string;
}): ReactElement {
  return (
    <RecordCardShell
      to={to}
      data-testid='task-card'
      className='flex min-w-0 flex-col gap-2 rounded-lg border border-border p-4 text-sm'
    >
      <div className='flex min-w-0 items-start justify-between gap-2'>
        <RecordLink to={to} className='min-w-0 break-words'>
          {applicationLabel(t, task)}
        </RecordLink>
        <StatusBadge tone={statusTone(task.status)} size='sm'>
          {recordStatusLabel(t, task.status)}
        </StatusBadge>
      </div>
      <div className='flex min-w-0 flex-col gap-1 text-muted-foreground'>
        <span className='tabular-nums'>{applicationItem(t, locale, task)}</span>
        <span className='break-words'>
          {nodeLabel(t, task.nodeKey)} · {task.applicantName ?? '-'}
        </span>
      </div>
      {card.actions ? (
        <div className='flex justify-end' data-row-link-ignore=''>
          {card.actions}
        </div>
      ) : null}
    </RecordCardShell>
  );
}

/** 「我的申请」与「我的审批」共用的列表骨架；两者只是端点、页签与列不同。 */
export function ApprovalListPage({
  variant,
}: {
  readonly variant: 'mine' | 'tasks';
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const location = useLocation();
  const submit = useCan({ resource: APPROVAL_RESOURCE, action: 'submit' });
  const review = useCan({ resource: APPROVAL_RESOURCE, action: 'review' });
  const mine = variant === 'mine';
  const scopes = mine ? MINE_SCOPES : TASK_SCOPES;
  const sortColumns = mine
    ? ['createdAt', 'updatedAt', 'status']
    : ['createdAt', 'actedAt', 'dueAt'];
  // 两个业务动作任一持有者都可以进列表；端点再按申请人/审批人过滤数据。
  const enabled = mine ? submit.can || review.can : review.can;
  const list = useApprovalList<MineRow | TaskRow>({
    path: mine ? 'approvals/mine' : 'approvals/tasks',
    scopes,
    sortColumns,
    enabled,
  });

  const linkTo = useCallback(
    (id: string, task?: string) => {
      const params = new URLSearchParams(location.search);
      params.set('from', mine ? 'mine' : 'tasks');
      if (task) params.set('task', task);
      return {
        pathname: `/approvals/${encodeURIComponent(id)}`,
        search: `?${params.toString()}`,
      };
    },
    [location.search, mine],
  );

  const columns = useMemo<ColumnDef<MineRow | TaskRow>[]>(() => {
    if (mine) {
      return [
        {
          id: 'item',
          header: t('approvals.fields.item'),
          cell: ({ row }: CellContext<MineRow | TaskRow, unknown>) => {
            const item = row.original as MineRow;
            // 事项 = 什么审批 + 哪张单 + 多少钱，全用译文与服务端窄字段，不露英文键。
            return (
              <RecordLink
                data-testid='approval-link'
                to={linkTo(item.id)}
                className='flex min-w-0 flex-col gap-1 break-words'
              >
                <span>{workflowLabel(t, item.workflowKey)}</span>
                <span className='text-muted-foreground'>
                  {applicationLabel(t, {
                    docNo: item.docNo ?? null,
                    collectionName: item.collectionName,
                    approvalId: item.id,
                  })}
                </span>
                <span className='tabular-nums text-muted-foreground'>
                  {applicationItem(t, locale, item)}
                </span>
              </RecordLink>
            );
          },
        },
        {
          id: 'applicant',
          header: t('approvals.fields.applicant'),
          cell: ({ row }: CellContext<MineRow | TaskRow, unknown>) => {
            const name = (row.original as MineRow).applicantName;
            return (
              <span className='min-w-0 break-words'>
                {name === null || name === '' ? '-' : name}
              </span>
            );
          },
        },
        {
          id: 'status',
          header: t('approvals.fields.status'),
          cell: ({ row }) => {
            const status = row.original.status;
            return (
              <StatusBadge tone={statusTone(status)} size='sm'>
                {statusLabel(t, status)}
              </StatusBadge>
            );
          },
        },
        {
          id: 'currentRound',
          header: t('approvals.fields.currentRound'),
          cell: ({ row }) => (
            <span className='tabular-nums'>
              {(row.original as MineRow).currentRound}
            </span>
          ),
        },
        {
          id: 'updatedAt',
          header: t('approvals.fields.updatedAt'),
          cell: ({ row }) =>
            formatTime((row.original as MineRow).updatedAt, locale),
        },
      ];
    }
    return [
      {
        id: 'item',
        header: t('approvals.fields.item'),
        cell: ({ row }: CellContext<MineRow | TaskRow, unknown>) => (
          <span className='tabular-nums'>
            {applicationItem(t, locale, row.original)}
          </span>
        ),
      },
      {
        id: 'applicant',
        header: t('approvals.fields.applicant'),
        cell: ({ row }: CellContext<MineRow | TaskRow, unknown>) => {
          const name = (row.original as TaskRow).applicantName;
          return (
            <span className='min-w-0 break-words'>
              {name === null || name === '' ? '-' : name}
            </span>
          );
        },
      },
      {
        id: 'nodeKey',
        header: t('approvals.fields.nodeKey'),
        cell: ({ row }: CellContext<MineRow | TaskRow, unknown>) => {
          const item = row.original as TaskRow;
          return (
            <RecordLink
              data-testid='task-link'
              to={linkTo(item.approvalId, item.id)}
            >
              {nodeLabel(t, item.nodeKey)}
            </RecordLink>
          );
        },
      },
      {
        id: 'approvalId',
        header: t('approvals.fields.approvalId'),
        // SIMU-F11：显示服务端解析的单号；解析不了回落「类型名 + 短 id」。
        // SIMU-F17：单号本身也链到审批详情，并带上本任务 id 让「通过」等按钮可直接用。
        cell: ({ row }: CellContext<MineRow | TaskRow, unknown>) => {
          const item = row.original as TaskRow;
          return (
            <RecordLink
              data-testid='task-doc-link'
              to={linkTo(item.approvalId, item.id)}
            >
              {applicationLabel(t, item)}
            </RecordLink>
          );
        },
      },
      {
        id: 'status',
        header: t('approvals.fields.status'),
        cell: ({ row }) => {
          const status = row.original.status;
          return (
            <StatusBadge tone={statusTone(status)} size='sm'>
              {recordStatusLabel(t, status)}
            </StatusBadge>
          );
        },
      },
      {
        id: 'seq',
        header: t('approvals.fields.seq'),
        cell: ({ row }) => (
          <span className='tabular-nums'>{(row.original as TaskRow).seq}</span>
        ),
      },
      {
        id: 'dueAt',
        header: t('approvals.fields.dueAt'),
        cell: ({ row }) => formatTime((row.original as TaskRow).dueAt, locale),
      },
    ];
  }, [t, locale, linkTo, mine]);

  const skeleton = list.skeleton;
  return (
    <ListPage
      title={t(mine ? 'approvals.mine.title' : 'approvals.tasks.title')}
      description={t(
        mine ? 'approvals.mine.description' : 'approvals.tasks.description',
      )}
      tabs={
        <ListTabs
          items={scopes.map((scope) => ({
            key: scope,
            label: t(`approvals.scope.${scope}`),
          }))}
          value={list.scope}
          onChange={list.setScope}
        />
      }
    >
      <DataTable<MineRow | TaskRow>
        rowLink={(row) => {
          if (skeleton) return undefined;
          const to = mine
            ? linkTo(row.original.id)
            : linkTo(
                (row.original as TaskRow).approvalId,
                (row.original as TaskRow).id,
              );
          return `${to.pathname}${to.search}`;
        }}
        columns={
          skeleton
            ? skeletonColumns(
                columns,
                (row) => t('erp.list.loadingRow', { row }),
                true,
              )
            : columns
        }
        data={
          skeleton
            ? skeletonRows<MineRow | TaskRow>(SKELETON_ROW_COUNT)
            : list.rows
        }
        getRowId={(row, index) => (skeleton ? `skeleton-${index}` : row.id)}
        manualPagination
        rowCount={list.total}
        paginationState={list.paginationState}
        onPaginationChange={list.onPaginationChange}
        pageSizeOptions={list.pageSizeOptions}
        manualSorting
        sortingState={list.sortingState}
        onSortingChange={list.onSortingChange}
        sortableColumns={list.sortableColumns}
        loading={list.loading}
        loadingIdentity={list.requestPath}
        listState={
          enabled ? (skeleton ? undefined : list.listState) : 'forbidden'
        }
        onRetry={list.reload}
        onClearFilters={list.clearFilters}
        filtered={list.filtered}
        emptyMessage={t(
          mine ? 'approvals.mine.empty' : 'approvals.tasks.empty',
        )}
        renderCard={
          mine
            ? undefined
            : (row, card) =>
                skeleton ? (
                  <article className='flex flex-col gap-2 rounded-lg border border-border p-4'>
                    <Skeleton aria-hidden='true' className='h-5 w-3/5' />
                    <Skeleton aria-hidden='true' className='h-4 w-1/2' />
                  </article>
                ) : (
                  <TaskCard
                    task={row.original as TaskRow}
                    card={card}
                    to={linkTo(
                      (row.original as TaskRow).approvalId,
                      (row.original as TaskRow).id,
                    )}
                    t={t}
                    locale={locale}
                  />
                )
        }
        search={
          <ListSearch
            value={list.q}
            onSearch={list.setSearch}
            label={t('approvals.searchLabel')}
          />
        }
        summary={<ResultCount count={list.total} />}
      />
    </ListPage>
  );
}
