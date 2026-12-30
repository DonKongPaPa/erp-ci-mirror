import { labelOrDash } from '../../lib/display-values.js';
import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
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
import {
  FilterRow,
  FilterToggle,
  ListPage,
  ListSearch,
  NewButton,
  SelectFilter,
} from '#components/erp/list-page';
import {
  SKELETON_ROW_COUNT,
  skeletonColumns,
  skeletonRows,
} from '#components/erp/list-skeleton';
import { useEntityList } from '#components/erp/list-state';
import { useOptionPage } from '#components/erp/options';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';
import { downloadCsv } from '#components/erp/list-import-export-csv';
import { Button } from '#components/ui/button';
import { Checkbox } from '#components/ui/checkbox';

import { formatDateTime } from '../stock/format.js';

import {
  MesSettingsClient,
  type OperationImportResult,
  type SettingsRow,
} from './client.js';
import { OperationsBulkConfigDialog } from './operations/bulk-config.js';
import { OperationsImportDialog } from './operations/import-dialog.js';
import {
  OperationsReorderDialog,
  type OperationsReorderRow,
} from './operations/reorder-dialog.js';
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
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const location = useLocation();
  const client = useMemo(() => new MesSettingsClient(api), [api]);
  const view = useCan({ resource: MES_RESOURCE, action: 'view' });
  const maintain = useCan({ resource: MES_RESOURCE, action: 'maintain' });
  const bulkKind = kind === 'operations' && maintain.can;
  const list = useEntityList<SettingsRow>({
    path: MES_ENDPOINTS[kind],
    fixed: { active: 'all' },
    // RS-MFG-003：只有工序列表带工作中心与展示状态两个筛选。
    filterKeys: kind === 'operations' ? ['workCenterId', 'displayStatus'] : [],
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
  const [filtersOpen, setFiltersOpen] = useState(false);
  // RS-MFG-004：批量配置与保存排序只在工序页、且持 maintain 时出现。
  const [bulkIds, setBulkIds] = useState<readonly string[]>();
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState<string>();
  const [reorderRows, setReorderRows] = useState<readonly OperationsReorderRow[]>();
  const [reorderBusy, setReorderBusy] = useState(false);
  const [reorderError, setReorderError] = useState<string>();
  // RS-MFG-004：导出按同一组筛选下载全部匹配行；导入只给持 maintain 的会话。
  const [exportBusy, setExportBusy] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string>();
  const [importResult, setImportResult] = useState<OperationImportResult>();

  const bulkSave = async (patch: Record<string, unknown>): Promise<void> => {
    const ids = bulkIds ?? [];
    setBulkBusy(true);
    setBulkError(undefined);
    try {
      await client.bulkUpdateOperations(ids, patch);
      setBulkIds(undefined);
      list.reload();
      toaster.show({
        type: 'success',
        title: t('mesSettings.bulk.saved', { count: ids.length }),
      });
    } catch {
      setBulkError(t('mesSettings.bulk.failed'));
    } finally {
      setBulkBusy(false);
    }
  };

  const openReorder = async (): Promise<void> => {
    setReorderBusy(true);
    setReorderError(undefined);
    try {
      const page = await client.list('operations', { page: 1, pageSize: 100 });
      setReorderRows(
        page.items.map((row) => ({
          id: row.id,
          label: `${row.code ?? ''} ${row.name}`.trim(),
        })),
      );
    } catch {
      setReorderError(t('mesSettings.reorder.failed'));
    } finally {
      setReorderBusy(false);
    }
  };

  const reorderSave = async (
    items: readonly { readonly id: string; readonly sortOrder: number }[],
  ): Promise<void> => {
    setReorderBusy(true);
    setReorderError(undefined);
    try {
      await client.reorderOperations(items);
      setReorderRows(undefined);
      list.reload();
      toaster.show({ type: 'success', title: t('mesSettings.reorder.saved') });
    } catch {
      setReorderError(t('mesSettings.reorder.failed'));
    } finally {
      setReorderBusy(false);
    }
  };

  const exportCsv = async (): Promise<void> => {
    setExportBusy(true);
    try {
      const csv = await client.exportOperations({
        ...(list.q === '' ? {} : { q: list.q }),
        ...(list.filters.workCenterId === undefined
          ? {}
          : { workCenterId: list.filters.workCenterId }),
        ...(list.filters.displayStatus === undefined
          ? {}
          : { displayStatus: list.filters.displayStatus }),
      });
      downloadCsv('operations.csv', csv);
      toaster.show({ type: 'success', title: t('mesSettings.exportSuccess') });
    } catch {
      toaster.show({ type: 'error', title: t('mesSettings.exportFailed') });
    } finally {
      setExportBusy(false);
    }
  };

  const importCsv = async (csv: string): Promise<void> => {
    setImportBusy(true);
    setImportError(undefined);
    try {
      setImportResult(await client.importOperations(csv));
      list.reload();
    } catch {
      setImportError(t('mesSettings.import.failed'));
    } finally {
      setImportBusy(false);
    }
  };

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
    // RS-MFG-007：不良品项服务端只回时间、不回新建人，所以两类列分开拼。
    // 新建时间与全站其它列表一致：固定时区的本地时间（带年份），不是服务端原串。
    const createdAtColumn: ColumnDef<SettingsRow> = {
      id: 'createdAt',
      header: t('mesSettings.fields.createdAt'),
      cell: ({ row }) =>
        row.original.createdAt ? (
          <span className='tabular-nums'>
            {formatDateTime(row.original.createdAt, locale)}
          </span>
        ) : (
          DASH
        ),
    };
    const creatorColumns: ColumnDef<SettingsRow>[] = [
      {
        id: 'createdBy',
        header: t('mesSettings.fields.createdBy'),
        cell: ({ row }) => row.original.createdBy?.name ?? DASH,
      },
      createdAtColumn,
    ];
    if (kind === 'workCenters')
      base.push(
        {
          id: 'managerUserId',
          header: t('mesSettings.fields.manager'),
          // D3：负责人列显示读端点带回的姓名；没有负责人（或姓名取不到）时画破折号。
          // 不再用 labelOrDash(managerUserId)：15 位数字形标识不是 UUID，会被原样画出来。
          cell: ({ row }) => row.original.managerName ?? DASH,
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
          cell: ({ row }) => labelOrDash(row.original.productId),
        },
        {
          id: 'stepCount',
          header: t('mesSettings.fields.stepCount'),
          cell: ({ row }) => row.original.stepCount ?? DASH,
        },
        ...creatorColumns,
      );
    if (kind === 'defectItems') base.push(createdAtColumn);
    base.push({
      id: 'active',
      header: t('erp.fields.status'),
      cell: ({ row }) => <ActiveBadge active={row.original.active === true} />,
    });
    if (maintain.can) base.push(actions);
    // RS-MFG-004：工序页给持 maintain 的人一列勾选，批量按钮只对勾选的行生效。
    const selectable: ColumnDef<SettingsRow>[] = bulkKind
      ? [
          {
            id: 'select',
            header: ({ table }) => (
              <Checkbox
                aria-label={t('mesSettings.bulk.selectAll')}
                checked={table.getIsAllPageRowsSelected()}
                onCheckedChange={(checked) =>
                  table.toggleAllPageRowsSelected(checked === true)
                }
              />
            ),
            cell: ({ row }) => (
              <Checkbox
                aria-label={t('mesSettings.bulk.selectRow', {
                  name: row.original.name,
                })}
                checked={row.getIsSelected()}
                onCheckedChange={(checked) =>
                  row.toggleSelected(checked === true)
                }
              />
            ),
          },
        ]
      : [];
    return [...selectable, ...base];
  }, [t, locale, kind, location.search, maintain.can, bulkKind, busyId, workCenterName]);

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
        rowLink={(row) => (skeleton ? undefined : `${MES_PATHS[kind]}/${encodeURIComponent(row.original.id)}/edit${location.search}`)}
        cardMaxFields={Infinity}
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
        toolbar={(table) => {
          const ids = table
            .getSelectedRowModel()
            .rows.map((row) => row.original.id);
          const applied = ['workCenterId', 'displayStatus'].filter((key) =>
            Boolean(list.filters[key]),
          ).length;
          return (
            <>
              {kind === 'operations' ? (
                <FilterToggle
                  expanded={filtersOpen}
                  applied={applied}
                  onClick={() => setFiltersOpen((open) => !open)}
                />
              ) : null}
              {kind === 'operations' ? (
                <>
                  <Button
                    variant='outline'
                    disabled={exportBusy}
                    onClick={() => void exportCsv()}
                  >
                    {t('mesSettings.exportAction')}
                  </Button>
                  {maintain.can ? (
                    <Button
                      variant='outline'
                      onClick={() => {
                        setImportResult(undefined);
                        setImportError(undefined);
                        setImportOpen(true);
                      }}
                    >
                      {t('mesSettings.import.action')}
                    </Button>
                  ) : null}
                </>
              ) : null}
              {bulkKind ? (
                <>
                  <Button
                    variant='outline'
                    disabled={reorderBusy}
                    onClick={() => void openReorder()}
                  >
                    {t('mesSettings.reorder.action')}
                  </Button>
                  {ids.length > 0 ? (
                    <>
                      <span className='text-sm text-muted-foreground'>
                        {t('mesSettings.bulk.selected', { count: ids.length })}
                      </span>
                      <Button
                        variant='outline'
                        onClick={() => {
                          setBulkError(undefined);
                          setBulkIds(ids);
                        }}
                      >
                        {t('mesSettings.bulk.action')}
                      </Button>
                    </>
                  ) : null}
                </>
              ) : null}
            </>
          );
        }}
        filterPanel={
          kind === 'operations' && filtersOpen ? (
            <FilterRow>
              <SelectFilter
                label={t('mesSettings.filters.workCenter')}
                value={list.filters.workCenterId ?? ''}
                options={(workCenters.items ?? []).map((one) => ({
                  value: one.id,
                  label: one.code ? `${one.code} ${one.name}` : one.name,
                }))}
                onChange={(value) => list.setFilter('workCenterId', value)}
              />
              <SelectFilter
                label={t('mesSettings.filters.displayStatus')}
                value={list.filters.displayStatus ?? ''}
                options={[
                  {
                    value: 'active',
                    label: t('mesSettings.fields.displayStatusOn'),
                  },
                  {
                    value: 'inactive',
                    label: t('mesSettings.fields.displayStatusOff'),
                  },
                ]}
                onChange={(value) => list.setFilter('displayStatus', value)}
              />
            </FilterRow>
          ) : undefined
        }
      />
      {bulkIds !== undefined ? (
        <OperationsBulkConfigDialog
          count={bulkIds.length}
          busy={bulkBusy}
          error={bulkError}
          onClose={() => setBulkIds(undefined)}
          onConfirm={(patch) => void bulkSave(patch)}
        />
      ) : null}
      {reorderRows !== undefined ? (
        <OperationsReorderDialog
          rows={reorderRows}
          busy={reorderBusy}
          error={reorderError}
          onClose={() => setReorderRows(undefined)}
          onConfirm={(items) => void reorderSave(items)}
        />
      ) : null}
      {importOpen ? (
        <OperationsImportDialog
          busy={importBusy}
          error={importError}
          result={importResult}
          onClose={() => setImportOpen(false)}
          onConfirm={(csv) => void importCsv(csv)}
        />
      ) : null}
      {reorderError && reorderRows === undefined ? (
        <p role='alert' className='text-sm text-destructive'>
          {reorderError}
        </p>
      ) : null}
      {error ? (
        <p role='alert' className='text-sm text-destructive'>
          {error}
        </p>
      ) : null}
      <Outlet />
    </ListPage>
  );
}
