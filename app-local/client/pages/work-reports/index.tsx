import { labelOrDash } from '../../lib/display-values.js';
import { useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { Outlet } from 'react-router';

import { DataTable } from '#components/data-table';
import {
  FilterRow,
  FilterToggle,
  ListPage,
  NewButton,
  ResultCount,
  SelectFilter,
} from '#components/erp/list-page';
import {
  SKELETON_ROW_COUNT,
  skeletonColumns,
  skeletonRows,
} from '#components/erp/list-skeleton';
import { useEntityList } from '#components/erp/list-state';
import { usePersonOption } from '#components/erp/options';
import { PersonSelect } from '#components/erp/person-select';
import { personSelectLabels } from '#components/erp/select-labels';
import { RecordLink } from '#components/record-link';
import { StatusBadge } from '#components/status-badge';
import { DateField } from '#components/erp/date-field';

import {
  WorkReportsClient,
  type ShiftRow,
  type WorkOrderRow,
  type WorkReportRow,
} from './client.js';
import { formatDateTime } from '../orders/model.js';
import { goodRateText, inspectionStatusText, statusText } from './model.js';
import { WORK_REPORT_ENDPOINTS, WORK_REPORTS_RESOURCE } from './page-id.js';

const DASH = <span className='text-muted-foreground'>—</span>;
const FILTER_KEYS = [
  'workOrderId',
  'shiftId',
  'employeeUserId',
  'from',
  'to',
] as const;

/** 报工列表：筛选都进地址栏；良品率与状态由服务端给出或算出，页面只显示。 */
export default function WorkReportsPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const client = useMemo(() => new WorkReportsClient(api), [api]);
  const view = useCan({ resource: WORK_REPORTS_RESOURCE, action: 'view' });
  const create = useCan({ resource: WORK_REPORTS_RESOURCE, action: 'create' });
  const list = useEntityList<WorkReportRow>({
    path: WORK_REPORT_ENDPOINTS.list,
    filterKeys: FILTER_KEYS,
    searchable: false,
    enabled: view.can,
    pending: view.isPending,
  });
  const [expanded, setExpanded] = useState(false);
  const [orders, setOrders] = useState<readonly WorkOrderRow[]>([]);
  const [shifts, setShifts] = useState<readonly ShiftRow[]>([]);
  // D-149：刷新后地址栏只剩标识，按标识取一次姓名回显，不再枚举名单。
  const employee = usePersonOption(
    list.filters.employeeUserId ?? '',
    view.can,
  );

  useEffect(() => {
    if (view.isPending || !view.can) return;
    let alive = true;
    void (async () => {
      try {
        const [orderPage, shiftPage] = await Promise.all([
          client.reportableWorkOrders(),
          client.shifts(),
        ]);
        if (!alive) return;
        setOrders(orderPage.items);
        setShifts(shiftPage.items.filter((shift) => shift.active));
      } catch {
        // 筛选选项是辅助信息；取不到就退回显示编号，不让整个列表失败。
      }
    })();
    return () => {
      alive = false;
    };
  }, [client, view.can, view.isPending]);

  const columns = useMemo<ColumnDef<WorkReportRow>[]>(
    () => [
      {
        id: 'docNo',
        header: t('workReports.fields.docNo'),
        cell: ({ row }) => (
          <RecordLink to={`${row.original.id}`} className='whitespace-nowrap'>
            {row.original.docNo}
          </RecordLink>
        ),
      },
      {
        id: 'workOrder',
        header: t('workReports.fields.workOrder'),
        cell: ({ row }) =>
          orders.find((order) => order.id === row.original.workOrderId)?.docNo ??
          labelOrDash(row.original.workOrderId),
      },
      {
        id: 'shift',
        header: t('workReports.fields.shift'),
        cell: ({ row }) =>
          shifts.find((shift) => shift.id === row.original.shiftId)?.title ??
          labelOrDash(row.original.shiftId),
      },
      {
        id: 'employee',
        header: t('workReports.fields.employeeReadOnly'),
        cell: ({ row }) => labelOrDash(row.original.employee.name, labelOrDash(row.original.employee.userId)),
      },
      {
        id: 'workCenter',
        header: t('workReports.fields.workCenter'),
        cell: ({ row }) => row.original.workCenter?.name ?? row.original.workCenter?.code ?? DASH,
      },
      {
        id: 'equipment',
        header: t('workReports.fields.equipment'),
        cell: ({ row }) => row.original.equipment ?? DASH,
      },
      {
        id: 'note',
        header: t('workReports.fields.note'),
        cell: ({ row }) => row.original.note ?? DASH,
      },
      {
        id: 'inspectionStatus',
        header: t('workReports.fields.inspectionStatus'),
        cell: ({ row }) => inspectionStatusText(t, row.original.inspectionStatus),
      },
      {
        id: 'goodQty',
        header: t('workReports.fields.goodQty'),
        cell: ({ row }) => (
          <span className='tabular-nums'>{row.original.goodQty}</span>
        ),
      },
      {
        id: 'badQty',
        header: t('workReports.fields.badQty'),
        cell: ({ row }) => (
          <span className='tabular-nums'>{row.original.badQty}</span>
        ),
      },
      {
        id: 'goodRate',
        header: t('workReports.fields.goodRate'),
        cell: ({ row }) => (
          <span className='tabular-nums'>
            {goodRateText(row.original.goodRate)}
          </span>
        ),
      },
      {
        id: 'status',
        header: t('workReports.fields.status'),
        cell: ({ row }) => (
          <StatusBadge size='sm' tone={row.original.status === 'posted' ? 'success' : 'warning'}>
            {statusText(t, row.original.status)}
          </StatusBadge>
        ),
      },
      {
        id: 'reportedAt',
        header: t('workReports.fields.reportedAt'),
        cell: ({ row }) =>
          row.original.reportedAt ? formatDateTime(row.original.reportedAt, locale) : '',
      },
    ],
    [orders, shifts, t, locale],
  );

  const skeleton = list.skeleton;
  return (
    <ListPage
      title={t('workReports.title')}
      description={t('workReports.description')}
      actions={
        create.can ? (
          <NewButton
            to='/work-reports/new'
            label={t('workReports.actions.new')}
          />
        ) : undefined
      }
    >
      <DataTable<WorkReportRow>
        rowLink={(row) => (skeleton ? undefined : `${row.original.id}`)}
        columns={
          skeleton
            ? skeletonColumns(columns, (row) => t('erp.list.loadingRow', { row }), false)
            : columns
        }
        data={skeleton ? skeletonRows<WorkReportRow>(SKELETON_ROW_COUNT) : list.rows}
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
        emptyMessage={t('workReports.empty')}
        toolbar={() => (
          <FilterToggle
            expanded={expanded}
            applied={FILTER_KEYS.filter((key) => list.filters[key]).length}
            onClick={() => setExpanded((old) => !old)}
          />
        )}
        filterPanel={
          expanded ? (
            <FilterRow>
              <SelectFilter
                label={t('workReports.filters.workOrder')}
                value={list.filters.workOrderId ?? ''}
                options={orders.map((order) => ({
                  value: order.id,
                  label: order.docNo,
                }))}
                onChange={(value) => list.setFilter('workOrderId', value)}
              />
              <SelectFilter
                label={t('workReports.filters.shift')}
                value={list.filters.shiftId ?? ''}
                options={shifts.map((shift) => ({
                  value: shift.id,
                  label: shift.title,
                }))}
                onChange={(value) => list.setFilter('shiftId', value)}
              />
              <label className='flex w-48 flex-col gap-1.5'>
                <span className='text-sm font-medium'>
                  {t('workReports.filters.employee')}
                </span>
                <PersonSelect
                  value={list.filters.employeeUserId ?? ''}
                  onChange={(value) => list.setFilter('employeeUserId', value)}
                  selected={employee ?? null}
                  labels={personSelectLabels(t, t('workReports.filters.employee'))}
                />
              </label>
              <label className='flex w-48 flex-col gap-1.5'>
                <span className='text-sm font-medium'>
                  {t('workReports.filters.from')}
                </span>
                <DateField
                  ariaLabel={t('workReports.filters.from')}
                  value={list.filters.from ?? ''}
                  onChange={(value) => list.setFilter('from', value)}
                />
              </label>
              <label className='flex w-48 flex-col gap-1.5'>
                <span className='text-sm font-medium'>
                  {t('workReports.filters.to')}
                </span>
                <DateField
                  ariaLabel={t('workReports.filters.to')}
                  value={list.filters.to ?? ''}
                  onChange={(value) => list.setFilter('to', value)}
                />
              </label>
            </FilterRow>
          ) : undefined
        }
        summary={<ResultCount count={list.total} />}
      />
      {/* 新建、详情、编辑都是盖在列表上的子路由；没有它地址会变但页面仍是列表。 */}
      <Outlet />
    </ListPage>
  );
}
