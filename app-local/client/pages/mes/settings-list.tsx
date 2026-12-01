import { useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { DataTable } from '#components/data-table';
import { ActiveBadge } from '#components/erp/detail';
import { ListPage, ListSearch, NewButton } from '#components/erp/list-page';
import {
  SKELETON_ROW_COUNT,
  skeletonColumns,
  skeletonRows,
} from '#components/erp/list-skeleton';
import { useEntityList } from '#components/erp/list-state';
import { useOptionPage } from '#components/erp/options';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';

import { MesSettingsClient, type SettingsRow } from './client.js';
import {
  MES_ENDPOINTS,
  MES_OPERATION_LIMITS,
  MES_OPERATION_SWITCHES,
  MES_RESOURCE,
  MES_PATHS,
  type MesCrudKind,
} from './page-id.js';

const DASH = <span className='text-muted-foreground'>—</span>;

/**
 * 四个普通设置的列表壳：服务端分页、关键字搜索、行内 ⋮ 的编辑与停用。
 * 没有删除路由；停用是对 active 的 PATCH，被引用时服务端回 422，这里给一句可读的提示。
 */
export function MesSettingsList({
  kind,
}: {
  readonly kind: MesCrudKind;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const location = useLocation();
  const client = useMemo(() => new MesSettingsClient(api), [api]);
  const view = useCan({ resource: MES_RESOURCE, action: 'view' });
  const maintain = useCan({ resource: MES_RESOURCE, action: 'maintain' });
  const list = useEntityList<SettingsRow>({
    path: MES_ENDPOINTS[kind],
    fixed: { active: 'all' },
    enabled: view.can,
    pending: view.isPending,
  });
  // 工序行只存工作中心标识；与其它页面一样走现成的列表选项端点取名称，
  // 不在单元格里画裸标识，也不为这一列新增端点。
  const workCenters = useOptionPage<{ id: string; code: string; name: string }>(
    'work-centers',
    view.can && kind === 'operations',
  );
  const workCenterName = useCallback(
    (id: string | null | undefined): string =>
      (workCenters.items ?? []).find((one) => one.id === id)?.name ?? '',
    [workCenters.items],
  );
  const [busyId, setBusyId] = useState<string>();
  const [error, setError] = useState<string>();

  const toggle = async (row: SettingsRow): Promise<void> => {
    setBusyId(row.id);
    setError(undefined);
    try {
      await client.update(kind, row.id, { active: row.active !== true });
      list.reload();
    } catch {
      setError(t('mesSettings.errors.writeFailed'));
    } finally {
      setBusyId(undefined);
    }
  };
  const toggleRef = useRef(toggle);
  useEffect(() => {
    toggleRef.current = toggle;
  });

  const columns = useMemo<ColumnDef<SettingsRow>[]>(() => {
    const editTo = (id: string) => ({
      pathname: `${MES_PATHS[kind]}/${encodeURIComponent(id)}/edit`,
      search: location.search,
    });
    const actions: ColumnDef<SettingsRow> = {
      id: 'actions',
      header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
      cell: ({ row }) => {
        const one = row.original;
        return (
          <RowActions
            label={t('erp.fields.actionsFor', { name: one.name })}
            actions={[
              maintain.can
                ? {
                    key: 'edit',
                    label: t('erp.actions.edit'),
                    render: <Link to={editTo(one.id)} />,
                  }
                : null,
              maintain.can
                ? {
                    key: one.active === false ? 'activate' : 'deactivate',
                    label: t(
                      one.active === false
                        ? 'erp.actions.activate'
                        : 'erp.actions.deactivate',
                    ),
                    destructive: one.active !== false,
                    disabled: busyId === one.id,
                    onClick: () => void toggleRef.current(one),
                  }
                : null,
              maintain.can && kind === 'processRoutes'
                ? {
                    key: 'open',
                    label: t('mesSettings.steps.actions.edit'),
                    render: (
                      <Link
                        to={{
                          pathname: `${MES_PATHS.processRoutes}/${encodeURIComponent(one.id)}/steps`,
                          search: location.search,
                        }}
                      />
                    ),
                  }
                : null,
            ]}
          />
        );
      },
    };
    const codeKey = kind === 'processRoutes' ? 'docNo' : 'code';
    const base: ColumnDef<SettingsRow>[] = [
      {
        id: codeKey,
        header: t(
          codeKey === 'code'
            ? 'erp.fields.code'
            : 'mesSettings.processRoutes.fields.docNo',
        ),
        cell: ({ row }) => (
          <span className='font-medium tabular-nums'>
            {row.original.code ?? row.original.docNo ?? DASH}
          </span>
        ),
      },
      {
        id: 'name',
        header: t('erp.fields.name'),
        cell: ({ row }) => (
          <RecordLink to={editTo(row.original.id)}>
            {row.original.name}
          </RecordLink>
        ),
      },
    ];
    // RS-MFG-001/002/005：三张设置表都回新建人与新建时间；行里只画姓名与时间。
    const creatorColumns: ColumnDef<SettingsRow>[] = [
      {
        id: 'createdBy',
        header: t('mesSettings.fields.createdBy'),
        cell: ({ row }) => row.original.createdBy?.name ?? DASH,
      },
      {
        id: 'createdAt',
        header: t('mesSettings.fields.createdAt'),
        cell: ({ row }) => row.original.createdAt ?? DASH,
      },
    ];
    if (kind === 'workCenters')
      base.push(
        {
          id: 'managerUserId',
          header: t('mesSettings.fields.manager'),
          cell: ({ row }) => row.original.managerUserId ?? DASH,
        },
        {
          id: 'workerCount',
          header: t('mesSettings.fields.workerCount'),
          cell: ({ row }) => row.original.workerCount ?? DASH,
        },
        ...creatorColumns,
      );
    if (kind === 'operations') {
      base.push(
        {
          id: 'defaultWorkCenterId',
          header: t('mesSettings.fields.defaultWorkCenter'),
          cell: ({ row }) =>
            workCenterName(row.original.defaultWorkCenterId) || DASH,
        },
        {
          id: 'sortOrder',
          header: t('erp.fields.sortOrder'),
          cell: ({ row }) => row.original.sortOrder ?? DASH,
        },
        ...(MES_OPERATION_SWITCHES.map((key) => ({
          id: key,
          header: t(`mesSettings.fields.${key}`),
          cell: ({ row }: { row: { original: SettingsRow } }) =>
            row.original[key] === true
              ? t('mesSettings.fields.yes')
              : row.original[key] === false
                ? t('mesSettings.fields.no')
                : DASH,
        })) as ColumnDef<SettingsRow>[]),
        ...(MES_OPERATION_LIMITS.map((key) => ({
          id: key,
          header: t(`mesSettings.fields.${key}`),
          cell: ({ row }: { row: { original: SettingsRow } }) =>
            row.original[key] || DASH,
        })) as ColumnDef<SettingsRow>[]),
        ...creatorColumns,
      );
    }
    if (kind === 'processRoutes')
      base.push(
        {
          id: 'productId',
          header: t('mesSettings.fields.productId'),
          cell: ({ row }) => row.original.productId ?? DASH,
        },
        {
          id: 'stepCount',
          header: t('mesSettings.fields.stepCount'),
          cell: ({ row }) => row.original.stepCount ?? DASH,
        },
        ...creatorColumns,
      );
    base.push({
      id: 'active',
      header: t('erp.fields.status'),
      cell: ({ row }) => <ActiveBadge active={row.original.active === true} />,
    });
    if (maintain.can) base.push(actions);
    return base;
  }, [t, kind, location.search, maintain.can, busyId, workCenterName]);

  const copy = t(`mesSettings.${kind}.search`);
  const skeleton = list.skeleton;
  return (
    <ListPage
      title={t(`mesSettings.${kind}.title`)}
      description={t(`mesSettings.${kind}.description`)}
      actions={
        maintain.can ? (
          <NewButton
            to={`${MES_PATHS[kind]}/new${location.search}`}
            label={t(`mesSettings.${kind}.actions.new`)}
          />
        ) : undefined
      }
    >
      <DataTable<SettingsRow>
        columns={
          skeleton
            ? skeletonColumns(
                columns,
                (row) => t('erp.list.loadingRow', { row }),
                maintain.can,
              )
            : columns
        }
        data={
          skeleton ? skeletonRows<SettingsRow>(SKELETON_ROW_COUNT) : list.rows
        }
        getRowId={(row, index) => (skeleton ? `skeleton-${index}` : row.id)}
        manualPagination
        rowCount={list.total}
        paginationState={list.paginationState}
        onPaginationChange={list.onPaginationChange}
        pageSizeOptions={list.pageSizeOptions}
        pageSize={20}
        sortableColumns={list.sortableColumns}
        loading={list.loading}
        loadingIdentity={list.requestPath}
        listState={skeleton ? undefined : list.listState}
        onRetry={list.reload}
        onClearFilters={list.clearable ? list.clearFilters : undefined}
        filtered={list.filtered}
        pagination={!skeleton}
        showSelectedCount={false}
        emptyMessage={t(`mesSettings.${kind}.empty`)}
        emptyAction={
          maintain.can ? (
            <NewButton
              to={`${MES_PATHS[kind]}/new${location.search}`}
              label={t(`mesSettings.${kind}.actions.new`)}
            />
          ) : undefined
        }
        search={
          <ListSearch value={list.q} onSearch={list.setSearch} label={copy} />
        }
      />
      {error ? (
        <p role='alert' className='text-sm text-destructive'>
          {error}
        </p>
      ) : null}
      <Outlet />
    </ListPage>
  );
}
