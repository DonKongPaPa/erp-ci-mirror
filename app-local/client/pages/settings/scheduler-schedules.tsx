import { resolveListState, useApiClient } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import {
  useEffect,
  useMemo,
  useState,
  type ReactElement,
} from 'react';

import { DataTable } from '#components/data-table';
import { StatusBadge } from '#components/status-badge';
import { useTableUrlState } from '#hooks/use-table-url-state';
import type { ColumnDef } from '@tanstack/react-table';

import { SettingsModulePage } from './settings-module-page.js';
import { SettingsError } from './shared.js';

/**
 * R034-01「定时任务」：只读地看调度插件里声明了哪些周期任务、下次与上次
 * 什么时候跑、结果如何，以及最近几次运行记录。
 *
 * 数据只来自插件现成的两个只读接口：`GET /api/scheduler/schedules`（按页）
 * 与 `GET /api/scheduler/schedules/:scheduleId/occurrences`（按游标）。页面
 * 不提供启停、改 cron、手动触发，也不调用插件的 enable / disable 写入口。
 */

interface ScheduleRow {
  id: string;
  key: string;
  title: string;
  cron: string;
  timezone: string;
  runCount: number;
  nextRunAt?: string;
  lastRunAt?: string;
  scheduleStatus: 'active' | 'paused';
  targetState: string;
}

interface OccurrenceRow {
  id: string;
  scheduleId: string;
  status: string;
  reason?: string;
  startedAt: string;
  finishedAt?: string;
}

interface RecentRow extends OccurrenceRow {
  title: string;
}

const PAGE_SIZE_OPTIONS = [20, 50, 100] as const;

const occurrenceTone: Record<
  string,
  'neutral' | 'info' | 'warning' | 'success'
> = {
  pending: 'info',
  running: 'info',
  waiting: 'info',
  succeeded: 'success',
  failed: 'warning',
  skipped: 'neutral',
  cancelled: 'warning',
  timed_out: 'warning',
  triggered: 'info',
};

function formatTime(value: string | undefined, language: string) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(language, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
}

export default function SchedulerSchedulesPage(): ReactElement {
  const { t, i18n } = useTranslation();
  const api = useApiClient();
  const table = useTableUrlState({
    sortColumns: [],
    defaultPageSize: 20,
    pageSizeOptions: PAGE_SIZE_OPTIONS,
  });
  const [schedules, setSchedules] = useState<ScheduleRow[]>([]);
  const [recent, setRecent] = useState<RecentRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>();
  const [revision, setRevision] = useState(0);

  const page = table.paginationState.pageIndex + 1;
  const pageSize = table.paginationState.pageSize;

  // 第一页与翻页共用一条读路径：先取任务页，再逐条取最近 5 次运行记录。
  // 请求的 then 回调里改状态，effect 体内不同步 setState；重试只递增 revision。
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const pageData = await api.request<{
          data: ScheduleRow[];
          meta: { total: number };
        }>({
          path: 'scheduler/schedules',
          query: { page, pageSize },
          signal: controller.signal,
        });
        const histories = await Promise.all(
          pageData.data.map((row) =>
            api.request<{ data: OccurrenceRow[] }>({
              path: `scheduler/schedules/${encodeURIComponent(row.id)}/occurrences`,
              query: { pageSize: 5 },
              signal: controller.signal,
            }),
          ),
        );
        if (controller.signal.aborted) return;
        const recentRows = pageData.data
          .flatMap((row, index) =>
            histories[index].data.map((occurrence) => ({
              ...occurrence,
              title: row.title,
            })),
          )
          .sort((left, right) =>
            right.startedAt.localeCompare(left.startedAt),
          )
          .slice(0, 10);
        setSchedules(pageData.data);
        setRecent(recentRows);
        setTotal(pageData.meta.total);
        setError(undefined);
        setLoading(false);
      } catch (next) {
        if (controller.signal.aborted) return;
        setError(next);
        setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [api, page, pageSize, revision]);

  const retry = () => {
    setError(undefined);
    setLoading(true);
    setRevision((value) => value + 1);
  };

  const listState = resolveListState(
    {
      data: error ? undefined : schedules,
      error,
      isPending: loading && schedules.length === 0,
    },
    schedules.length,
    false,
  );

  const columns = useMemo<ColumnDef<ScheduleRow>[]>(
    () => [
      {
        id: 'title',
        header: t('schedulerSchedules.task'),
        enableSorting: false,
        cell: ({ row }) => (
          <div className='flex min-w-0 flex-col'>
            <span className='truncate font-medium'>{row.original.title}</span>
            <span className='truncate text-xs text-muted-foreground'>
              {row.original.key}
            </span>
          </div>
        ),
      },
      {
        id: 'rule',
        header: t('schedulerSchedules.rule'),
        enableSorting: false,
        cell: ({ row }) => (
          <span className='font-mono text-xs'>
            {row.original.cron} · {row.original.timezone}
          </span>
        ),
      },
      {
        id: 'nextRunAt',
        header: t('schedulerSchedules.nextRun'),
        enableSorting: false,
        cell: ({ row }) =>
          formatTime(row.original.nextRunAt, i18n.language) ||
          t('schedulerSchedules.notAvailable'),
      },
      {
        id: 'lastRunAt',
        header: t('schedulerSchedules.lastRun'),
        enableSorting: false,
        cell: ({ row }) =>
          formatTime(row.original.lastRunAt, i18n.language) ||
          t('schedulerSchedules.neverRun'),
      },
      {
        id: 'lastResult',
        header: t('schedulerSchedules.lastResult'),
        enableSorting: false,
        cell: ({ row }) => {
          const latest = recent.find(
            (occurrence) => occurrence.scheduleId === row.original.id,
          );
          if (!latest) return t('schedulerSchedules.notAvailable');
          return (
            <StatusBadge tone={occurrenceTone[latest.status] ?? 'neutral'}>
              {t(`schedulerSchedules.status.${latest.status}`, {
                defaultValue: latest.status,
              })}
            </StatusBadge>
          );
        },
      },
      {
        id: 'runCount',
        header: t('schedulerSchedules.runCount'),
        enableSorting: false,
        cell: ({ row }) => row.original.runCount,
      },
      {
        id: 'state',
        header: t('schedulerSchedules.state'),
        enableSorting: false,
        cell: ({ row }) => (
          <StatusBadge
            tone={
              row.original.scheduleStatus === 'active' ? 'success' : 'neutral'
            }
          >
            {t(`schedulerSchedules.stateLabel.${row.original.scheduleStatus}`)}
          </StatusBadge>
        ),
      },
    ],
    [t, i18n.language, recent],
  );

  const recentColumns = useMemo<ColumnDef<RecentRow>[]>(
    () => [
      {
        id: 'title',
        header: t('schedulerSchedules.task'),
        enableSorting: false,
        cell: ({ row }) => (
          <span className='block max-w-64 truncate'>{row.original.title}</span>
        ),
      },
      {
        id: 'startedAt',
        header: t('schedulerSchedules.startedAt'),
        enableSorting: false,
        cell: ({ row }) =>
          formatTime(row.original.startedAt, i18n.language),
      },
      {
        id: 'finishedAt',
        header: t('schedulerSchedules.finishedAt'),
        enableSorting: false,
        cell: ({ row }) =>
          formatTime(row.original.finishedAt, i18n.language) ||
          t('schedulerSchedules.notAvailable'),
      },
      {
        id: 'status',
        header: t('schedulerSchedules.result'),
        enableSorting: false,
        cell: ({ row }) => (
          <StatusBadge tone={occurrenceTone[row.original.status] ?? 'neutral'}>
            {t(`schedulerSchedules.status.${row.original.status}`, {
              defaultValue: row.original.status,
            })}
          </StatusBadge>
        ),
      },
      {
        id: 'reason',
        header: t('schedulerSchedules.reason'),
        enableSorting: false,
        cell: ({ row }) => (
          <span className='block max-w-64 truncate text-muted-foreground'>
            {row.original.reason || t('schedulerSchedules.notAvailable')}
          </span>
        ),
      },
    ],
    [t, i18n.language],
  );

  const recentState = resolveListState(
    {
      data: error ? undefined : recent,
      error: undefined,
      isPending: loading && recent.length === 0,
    },
    recent.length,
    false,
  );

  return (
    <SettingsModulePage title={t('schedulerSchedules.title')}>
      <p className='text-sm text-muted-foreground'>
        {t('schedulerSchedules.description')}
      </p>
      <SettingsError error={error} retry={retry} />
      <DataTable<ScheduleRow>
        columns={columns}
        data={schedules}
        getRowId={(row) => row.id}
        manualPagination
        rowCount={total}
        paginationState={table.paginationState}
        onPaginationChange={table.onPaginationChange}
        pageSizeOptions={table.pageSizeOptions}
        listState={listState}
        onRetry={retry}
        loading={loading && schedules.length > 0}
        emptyMessage={t('schedulerSchedules.empty')}
      />
      <div className='flex flex-col gap-4'>
        <h2 className='text-base font-medium'>
          {t('schedulerSchedules.recentTitle')}
        </h2>
        <p className='text-sm text-muted-foreground'>
          {t('schedulerSchedules.recentDescription')}
        </p>
        <DataTable<RecentRow>
          columns={recentColumns}
          data={recent}
          getRowId={(row) => row.id}
          pagination={false}
          listState={recentState}
          loading={loading && recent.length > 0}
          emptyMessage={t('schedulerSchedules.recentEmpty')}
        />
      </div>
      <p className='text-xs text-muted-foreground'>
        {t('schedulerSchedules.readOnlyHint')}
      </p>
    </SettingsModulePage>
  );
}
