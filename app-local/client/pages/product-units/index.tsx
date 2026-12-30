import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { ArrowLeft, Printer } from 'lucide-react';
import { useCallback, useMemo, useState, type ReactElement } from 'react';
import { useSearchParams } from 'react-router';

import { DataTable } from '#components/data-table';
import { VoidReasonDialog } from '#components/erp/void-reason-dialog';
import {
  FilterRow,
  FilterToggle,
  ListPage,
  ResultCount,
  SelectFilter,
} from '#components/erp/list-page';
import {
  SKELETON_ROW_COUNT,
  skeletonColumns,
  skeletonRows,
} from '#components/erp/list-skeleton';
import { useEntityList } from '#components/erp/list-state';
import { useOptionPage } from '#components/erp/options';
import { ScanField } from '#components/erp/scan-field';
import { archiveSelectLabels } from '#components/erp/select-labels';
import { WorkOrderSelect } from '#components/erp/work-order-select';
import { RowActions } from '#components/row-actions';
import { ActionGlyph } from '#components/action-glyph';
import { dayText } from '#lib/format';
import { StatusBadge } from '#components/status-badge';
import { Button } from '#components/ui/button';

import { ProductUnitsClient, type ProductUnitRow, type TraceResponse } from './client.js';
import { GenerateUnitsDialog } from './generate-dialog.js';
import { PRODUCT_UNITS_RESOURCE } from './page-id.js';
import { TraceByBatchPanel } from './trace-by-batch.js';

const STATUSES = ['generated', 'reported', 'received', 'void'] as const;
/**
 * 单台码相关标识一律换成单号 / 编码 / 名称。选项端点缺行时旧代码回退到裸 id，
 * 那是一串 UUID，既不可读又与打印提示不符；这里统一挡掉，没有可读值就显示破折号。
 */
const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const readable = (value: string): string => (UUID_LIKE.test(value) ? '' : value);

function toneOf(status: string): 'info' | 'warning' | 'success' | 'neutral' {
  if (status === 'generated') return 'info';
  if (status === 'reported') return 'warning';
  if (status === 'received') return 'success';
  return 'neutral';
}

/**
 * R-092 单台码页：按工单/状态筛码、生成、作废、打印文本标签；
 * 顶部的追溯框按单据读权限分段裁列，端点没有返回的段一律写明「没有权限查看」。
 * 客户、金额与联系方式既不在接口里，也不在这一页出现。
 */
export default function ProductUnitsPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const client = useMemo(() => new ProductUnitsClient(api), [api]);
  // 工单详情的「生成单台码」入口带 generate=1，直接进入生成对话框并锁定那张工单。
  const [searchParams] = useSearchParams();
  const presetWorkOrderId = searchParams.get('workOrderId') ?? undefined;
  const view = useCan({
    resource: PRODUCT_UNITS_RESOURCE,
    action: 'view',
  });
  const generating = useCan({
    resource: PRODUCT_UNITS_RESOURCE,
    action: 'generate',
  });
  const voiding = useCan({
    resource: PRODUCT_UNITS_RESOURCE,
    action: 'void',
  });
  const orderView = useCan({
    resource: { type: 'composite', id: 'workOrders' },
    action: 'view',
  });
  // R-006 反查入口与端点门槛一致：两张单据的读动作缺一不显示。
  const stockView = useCan({
    resource: { type: 'composite', id: 'inventory' },
    action: 'stockView',
  });
  const list = useEntityList<ProductUnitRow>({
    path: 'product-units',
    filterKeys: ['workOrderId', 'status'],
    enabled: view.can,
    pending: view.isPending,
  });
  const items = useOptionPage<{ id: string; code: string; name: string }>(
    'items',
    view.can,
  );
  const orders = useOptionPage<{ id: string; docNo: string }>(
    'work-orders',
    view.can && orderView.can,
  );
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [generateOpen, setGenerateOpen] = useState(
    searchParams.get('generate') === '1',
  );
  const [voidTarget, setVoidTarget] = useState<ProductUnitRow>();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [traceCode, setTraceCode] = useState('');
  const [trace, setTrace] = useState<TraceResponse>();
  const [traceError, setTraceError] = useState<string>();

  const itemOf = useCallback(
    (itemId: string) => (items.items ?? []).find((item) => item.id === itemId),
    [items.items],
  );
  const itemCode = useCallback(
    (itemId: string): string => readable(itemOf(itemId)?.code ?? ''),
    [itemOf],
  );
  const itemName = useCallback(
    (itemId: string): string => readable(itemOf(itemId)?.name ?? ''),
    [itemOf],
  );
  const itemSummary = useCallback(
    (itemId: string): string =>
      [itemCode(itemId), itemName(itemId)].filter(Boolean).join(' ') || '—',
    [itemCode, itemName],
  );
  const orderNo = useCallback(
    (workOrderId: string): string =>
      readable((orders.items ?? []).find((order) => order.id === workOrderId)?.docNo ?? ''),
    [orders.items],
  );
  /** 行操作与确认框的可读名字：工单号优先，其次产品编码、名称，都没有才用破折号。 */
  const unitLabel = useCallback(
    (row: ProductUnitRow): string =>
      orderNo(row.workOrderId) ||
      itemCode(row.itemId) ||
      itemName(row.itemId) ||
      '—',
    [orderNo, itemCode, itemName],
  );

  const runVoid = async (row: ProductUnitRow, reason: string): Promise<void> => {
    setBusy(true);
    setActionError(undefined);
    try {
      await client.voidUnit(row.id, reason);
      toaster.show({
        type: 'success',
        title: t('productUnits.toasts.voided', { name: unitLabel(row) }),
      });
      setVoidTarget(undefined);
      list.reload();
    } catch {
      setVoidTarget(undefined);
      setActionError(t('productUnits.errors.actionFailed'));
      list.reload();
    } finally {
      setBusy(false);
    }
  };

  // 扫码回调直接带码查询，不走「先 setState 再读 state」那一拍。
  const runTrace = async (scanned?: string): Promise<void> => {
    const code = (scanned ?? traceCode).trim();
    if (code === '') return;
    setTrace(undefined);
    setTraceError(undefined);
    try {
      setTrace(await client.trace(code));
    } catch {
      setTraceError(t('productUnits.trace.notFound'));
    }
  };

  const columns = useMemo<ColumnDef<ProductUnitRow>[]>(() => {
    const actions: ColumnDef<ProductUnitRow> = {
      id: 'actions',
      header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
      cell: ({ row }) => (
        <RowActions
          label={t('productUnits.actionsFor', { name: unitLabel(row.original) })}
          actions={[
            voiding.can && row.original.status === 'generated' && {
              key: 'void',
              label: t('productUnits.actions.void'),
              destructive: true,
              disabled: busy,
              onClick: () => setVoidTarget(row.original),
            },
          ]}
        />
      ),
    };
    return [
      {
        id: 'unitCode',
        header: t('productUnits.columns.code'),
        cell: ({ row }) => (
          <span className='font-medium tabular-nums'>
            {readable(row.original.unitCode) || '—'}
          </span>
        ),
      },
      {
        id: 'workOrder',
        header: t('productUnits.columns.workOrder'),
        cell: ({ row }) => <span>{orderNo(row.original.workOrderId) || '—'}</span>,
      },
      {
        id: 'item',
        header: t('productUnits.columns.product'),
        cell: ({ row }) => <span>{itemSummary(row.original.itemId)}</span>,
      },
      {
        id: 'status',
        header: t('erp.fields.status'),
        cell: ({ row }) => (
          <StatusBadge size='sm' tone={toneOf(row.original.status)}>
            {t(`productUnits.status.${row.original.status}`)}
          </StatusBadge>
        ),
      },
      {
        id: 'reportedAt',
        header: t('productUnits.columns.reportedAt'),
        cell: ({ row }) => (
          <span className='tabular-nums'>
            {dayText(row.original.reportedAt) || '—'}
          </span>
        ),
      },
      {
        id: 'createdAt',
        header: t('productUnits.columns.createdAt'),
        cell: ({ row }) => (
          <span className='tabular-nums'>
            {dayText(row.original.createdAt) || '—'}
          </span>
        ),
      },
      ...(voiding.can ? [actions] : []),
    ];
  }, [t, voiding.can, busy, itemSummary, orderNo, unitLabel]);

  const statusOptions = useMemo(
    () =>
      STATUSES.map((status) => ({
        value: status,
        label: t(`productUnits.status.${status}`),
      })),
    [t],
  );
  const applied = Object.values(list.filters).filter(Boolean).length;
  const skeleton = list.skeleton;
  const shownCodes = list.rows;

  const segment = (label: string, value: string, key?: string): ReactElement => (
    <div className='flex min-w-0 flex-col gap-1'>
      <span className='text-xs text-muted-foreground'>{label}</span>
      <span className='break-words text-sm' data-segment={key}>
        {value}
      </span>
    </div>
  );
  const denied = t('productUnits.trace.noPermission');

  return (
    <ListPage
      title={t('productUnits.title')}
      description={t('productUnits.description')}
      actions={
        generating.can ? (
          <Button onClick={() => setGenerateOpen(true)}>
            <ActionGlyph action='create' />
            {t('productUnits.actions.generate')}
          </Button>
        ) : undefined
      }
    >
      <div className='flex flex-col gap-2 rounded-lg border border-border bg-card p-4'>
        <h2 className='text-sm font-medium'>{t('productUnits.trace.title')}</h2>
        <div data-testid='trace-scan' className='w-full max-w-xs'>
          <ScanField
            label={t('productUnits.trace.label')}
            placeholder={t('productUnits.trace.placeholder')}
            actionLabel={t('productUnits.trace.action')}
            onCode={(code) => {
              setTraceCode(code);
              void runTrace(code);
            }}
          />
        </div>
        {traceError ? (
          <p role='alert' className='text-sm text-destructive'>
            {traceError}
          </p>
        ) : null}
        {trace ? (
          <div className='grid gap-3 sm:grid-cols-2'>
            {segment(
              t('productUnits.trace.workOrder'),
              trace.workOrder?.docNo ?? denied,
              'workOrder',
            )}
            {segment(
              t('productUnits.trace.reportDate'),
              trace.reports === undefined
                ? denied
                : trace.reports
                    .map((report) => dayText(report.reportedAt))
                    .filter(Boolean)
                    .join('、') || '—',
              'reports',
            )}
            {segment(
              t('productUnits.trace.reporter'),
              trace.reports === undefined
                ? denied
                : trace.reports
                    .map((report) => report.employee.name)
                    .filter(Boolean)
                    .join('、') || '—',
              'reporter',
            )}
            {segment(
              t('productUnits.trace.batches'),
              trace.batches === undefined
                ? denied
                : trace.batches.join('、') || '—',
              'batches',
            )}
            {segment(
              t('productUnits.trace.receipt'),
              trace.receipt === undefined
                ? denied
                : trace.receipt?.docNo ?? '—',
              'receipt',
            )}
          </div>
        ) : null}
      </div>

      {orderView.can && stockView.can ? (
        <TraceByBatchPanel client={client} items={items.items ?? []} />
      ) : null}

      {printing ? (
        <div className='flex flex-col gap-4'>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <p className='text-sm text-muted-foreground'>
              {t('productUnits.print.count', { count: shownCodes.length })}
            </p>
            <div className='flex flex-wrap gap-2'>
              <Button
                variant='outline'
                onClick={() => {
                  setPrinting(false);
                  list.clearFilters();
                }}
              >
                <ArrowLeft data-icon='inline-start' aria-hidden='true' />
                {t('productUnits.actions.back')}
              </Button>
              <Button onClick={() => window.print?.()}>
                <Printer data-icon='inline-start' aria-hidden='true' />
                {t('productUnits.actions.print')}
              </Button>
            </div>
          </div>
          <p className='text-sm text-muted-foreground'>
            {t('productUnits.print.hint')}
          </p>
          <div className='grid gap-3 sm:grid-cols-2 xl:grid-cols-3'>
            {shownCodes.map((row) => (
              <div
                key={row.id}
                className='flex flex-col gap-2 rounded-lg border border-border bg-card p-4'
              >
                <span className='font-medium break-words tabular-nums'>
                  {readable(row.unitCode) || '—'}
                </span>
                <span className='text-sm'>{orderNo(row.workOrderId) || '—'}</span>
                <span className='text-sm'>{itemSummary(row.itemId)}</span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <DataTable<ProductUnitRow>
          columns={
            skeleton
              ? skeletonColumns(columns, (row) => t('erp.list.loadingRow', { row }), voiding.can)
              : columns
          }
          data={skeleton ? skeletonRows<ProductUnitRow>(SKELETON_ROW_COUNT) : shownCodes}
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
          onClearFilters={list.clearFilters}
          filtered={list.filtered}
          pagination={!skeleton}
          showSelectedCount={false}
          emptyMessage={t('productUnits.empty')}
          getColumnLabel={(column) => {
            const header = column.columnDef.header;
            return typeof header === 'string' ? header : column.id;
          }}
          toolbar={() => (
            <>
              <FilterToggle
                expanded={filtersOpen}
                applied={applied}
                onClick={() => setFiltersOpen((open) => !open)}
              />
              <ResultCount count={list.total} />
              <Button
                variant='outline'
                onClick={() => setPrinting(true)}
              >
                <Printer data-icon='inline-start' aria-hidden='true' />
                {t('productUnits.actions.print')}
              </Button>
            </>
          )}
          filterPanel={
            filtersOpen ? (
              <FilterRow>
                <label className='flex w-48 flex-col gap-1.5'>
                  <span className='text-sm font-medium'>
                    {t('productUnits.filters.workOrder')}
                  </span>
                  <WorkOrderSelect
                    value={list.filters.workOrderId ?? ''}
                    onChange={(value) => list.setFilter('workOrderId', value)}
                    labels={archiveSelectLabels(t, t('productUnits.filters.workOrder'))}
                  />
                </label>
                <SelectFilter
                  label={t('productUnits.filters.status')}
                  value={list.filters.status ?? ''}
                  options={statusOptions}
                  onChange={(value) => list.setFilter('status', value)}
                />
              </FilterRow>
            ) : undefined
          }
        />
      )}

      {actionError ? (
        <p role='alert' className='text-sm text-destructive'>
          {actionError}
        </p>
      ) : null}
      <VoidReasonDialog
        open={voidTarget !== undefined}
        summary={voidTarget ? unitLabel(voidTarget) : ''}
        error={actionError ? <span role='alert'>{actionError}</span> : undefined}
        busy={busy}
        onCancel={() => setVoidTarget(undefined)}
        onConfirm={(reason) => {
          if (voidTarget) void runVoid(voidTarget, reason);
        }}
      />
      {generating.can ? (
        <GenerateUnitsDialog
          open={generateOpen}
          onOpenChange={setGenerateOpen}
          workOrderId={presetWorkOrderId}
          onGenerated={() => list.reload()}
        />
      ) : null}
    </ListPage>
  );
}
