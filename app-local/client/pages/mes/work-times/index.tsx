import { useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Outlet } from 'react-router';

import { DataTable } from '#components/data-table';
import { ActiveBadge } from '#components/erp/detail';
import { ListPage, ListSearch, NewButton } from '#components/erp/list-page';
import { useEntityList } from '#components/erp/list-state';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';

import { WorkTimesClient, type WorkTimeRow } from './client.js';
import { MES_RESOURCE } from '../page-id.js';

const DASH = <span className='text-muted-foreground'>—</span>;

/** 复刻补齐 第 4 条：工作时间设置页，五个设置页之外的第六个页签。 */
export default function WorkTimesPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const client = useMemo(() => new WorkTimesClient(api), [api]);
  const view = useCan({ resource: MES_RESOURCE, action: 'view' });
  const maintain = useCan({ resource: MES_RESOURCE, action: 'maintain' });
  const list = useEntityList<WorkTimeRow>({
    path: 'work-time-settings',
    fixed: { active: 'all' },
    enabled: view.can,
    pending: view.isPending,
  });
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();

  const toggle = async (row: WorkTimeRow): Promise<void> => {
    setBusy(row.id); setError(undefined);
    try {
      await client.update(row.id, { active: !row.active });
      list.reload();
    } catch {
      setError(t('mesSettings.errors.writeFailed'));
    } finally {
      setBusy(undefined);
    }
  };
  // 与设置列表页一致：列定义只依赖稳定值，toggle 每次渲染都会换引用，走 ref 取最新一份。
  const toggleRef = useRef(toggle);
  useEffect(() => {
    toggleRef.current = toggle;
  });

  const columns = useMemo<ColumnDef<WorkTimeRow>[]>(() => [
    {
      id: 'code',
      header: t('workTimes.fields.code'),
      cell: ({ row }) => (
        <RecordLink to={`${row.original.id}/edit`}>{row.original.code}</RecordLink>
      ),
    },
    {
      id: 'workdays',
      header: t('workTimes.fields.workdays'),
      cell: ({ row }) => row.original.workdays ?? DASH,
    },
    {
      id: 'workTime',
      header: t('workTimes.fields.workTime'),
      cell: ({ row }) => row.original.workTime ?? DASH,
    },
    {
      id: 'active',
      header: t('erp.fields.status'),
      cell: ({ row }) => <ActiveBadge active={row.original.active} />,
    },
    ...(maintain.can ? [{
      id: 'actions',
      header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
      cell: ({ row }: { row: { original: WorkTimeRow } }) => (
        <RowActions
          label={t('erp.fields.actionsFor', { name: row.original.code })}
          actions={[
            { key: 'edit', label: t('erp.actions.edit'), render: <RecordLink to={`${row.original.id}/edit`} /> },
            {
              key: 'toggle',
              label: row.original.active ? t('erp.actions.deactivate') : t('erp.actions.activate'),
              destructive: row.original.active,
              onClick: () => void toggleRef.current(row.original),
              disabled: busy === row.original.id,
            },
          ]}
        />
      ),
    }] as ColumnDef<WorkTimeRow>[] : []),
  ], [t, maintain.can, busy]);

  return (
    <ListPage
      title={t('workTimes.title')}
      description={t('workTimes.description')}
      actions={maintain.can ? <NewButton to='/mes/work-times/new' label={t('workTimes.actions.new')} /> : undefined}
    >
      {error ? <p role='alert' className='text-sm text-destructive'>{error}</p> : null}
      <DataTable<WorkTimeRow>
        rowLink={(row) => (list.skeleton ? undefined : `${row.original.id}/edit`)}
        columns={list.skeleton ? [] : columns}
        data={list.skeleton ? [] : list.rows}
        getRowId={(row) => row.id}
        manualPagination
        rowCount={list.total}
        paginationState={list.paginationState}
        onPaginationChange={list.onPaginationChange}
        pageSizeOptions={list.pageSizeOptions}
        loading={list.loading}
        loadingIdentity={list.requestPath}
        listState={list.listState}
        onRetry={list.reload}
        filtered={list.filtered}
        emptyMessage={t('workTimes.empty')}
        search={<ListSearch value={list.q} onSearch={list.setSearch} label={t('workTimes.searchLabel')} />}
      />
      <Outlet />
    </ListPage>
  );
}
