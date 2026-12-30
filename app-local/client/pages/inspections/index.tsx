import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import { PlusIcon, Search } from 'lucide-react';
import { Link, Outlet, useLocation } from 'react-router';

import { DataTable } from '#components/data-table';
import { ConfirmDialog } from '#components/erp/confirm';
import { VoidReasonDialog } from '#components/erp/void-reason-dialog';
import {
  FilterRow,
  FilterToggle,
  ListPage,
  ListSearch,
  ResultCount,
  SelectFilter,
} from '#components/erp/list-page';
import {
  SKELETON_ROW_COUNT,
  skeletonColumns,
  skeletonRows,
} from '#components/erp/list-skeleton';
import { useEntityList } from '#components/erp/list-state';
import { errorText } from '#components/erp/messages';
import { PartnerFilter } from '#components/erp/partner-filter';
import { LongTextPreview } from '#components/long-text';
import { RecordCard, RecordCardSkeleton } from '#components/erp/record-card';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';
import { Button } from '#components/ui/button';

import { DateFilter } from '../orders/fields.js';
import { formatNumber } from '../orders/model.js';
import type { Choice } from '../orders/reference.js';
import { InspectionsClient, type InspectionSummary } from './client.js';
import {
  Dash,
  InspectionSceneBadge,
  InspectionStatusBadge,
} from './fields.js';
import { completionOutcomeOf } from './model.js';
import {
  INSPECTIONS_LIST_KEYS,
  INSPECTIONS_RESOURCE,
} from './page-id.js';

const STATUSES = ['pending', 'passed', 'partial', 'failed', 'void'] as const;
// R-117：OQC 出货检验与自由质检单沿用同一批端点，列表按 scene 区分。
const SCENES = ['iqc', 'ipqc', 'fqc', 'oqc', 'free'] as const;

/** 列表页的主操作：常规高度、左侧图标、可见焦点；地址栏的筛选条件照旧带到新建页。 */
function NewInspectionLink({
  to,
  label,
}: {
  readonly to: string;
  readonly label: string;
}): ReactElement {
  return (
    <Button
      nativeButton={false}
      render={<Link to={to} />}
      className='focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
    >
      <PlusIcon data-icon='inline-start' aria-hidden='true' />
      {label}
    </Button>
  );
}

/**
 * 来料检验单列表：筛选项只取端点支持的（状态、日期、采购订单、供应商、关键字），
 * 按会话持有的动作决定行操作，不按角色名猜；采购只有 view，看不到写入口。
 */
export default function InspectionsPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const location = useLocation();
  const client = useMemo(() => new InspectionsClient(api), [api]);
  const view = useCan({ resource: INSPECTIONS_RESOURCE, action: 'view' });
  const create = useCan({ resource: INSPECTIONS_RESOURCE, action: 'create' });
  const update = useCan({ resource: INSPECTIONS_RESOURCE, action: 'update' });
  const complete = useCan({ resource: INSPECTIONS_RESOURCE, action: 'complete' });
  const voiding = useCan({ resource: INSPECTIONS_RESOURCE, action: 'void' });
  const list = useEntityList<InspectionSummary>({
    path: 'inspections',
    filterKeys: ['status', 'scene', 'purchaseOrderId', 'supplierId', 'from', 'to'],
    enabled: view.can,
    pending: view.isPending,
  });
  const [orders, setOrders] = useState<readonly {
    id: string; orderNo: string; supplier: { id: string; name: string } | null;
  }[]>([]);
  useEffect(() => {
    if (!view.can) return;
    const controller = new AbortController();
    client
      .orderOptions({ page: 1, pageSize: 100 })
      .then((page) => {
        if (!controller.signal.aborted) setOrders(page.items);
      })
      .catch(() => {
        if (!controller.signal.aborted) setOrders([]);
      });
    return () => controller.abort();
  }, [client, view.can]);

  const applied = [
    list.filters.status,
    list.filters.scene,
    list.filters.purchaseOrderId,
    list.filters.supplierId,
    list.filters.from,
    list.filters.to,
  ].filter(Boolean).length;
  const [expanded, setExpanded] = useState(false);
  const filtersOpen = expanded || applied > 0;
  const [busyId, setBusyId] = useState<string>();
  const [voidRow, setVoidRow] = useState<InspectionSummary>();
  const [completeTarget, setCompleteTarget] = useState<{
    readonly row: InspectionSummary;
    readonly outcome: ReturnType<typeof completionOutcomeOf>;
  }>();
  const [actionError, setActionError] = useState<string>();

  const act = async (kind: 'complete' | 'void', row: InspectionSummary, reason?: string): Promise<void> => {
    setBusyId(row.id);
    setActionError(undefined);
    try {
      if (kind === 'void') await client.void(row.id, reason ?? '');
      else await client.complete(row.id);
      toaster.show({
        type: 'success',
        title: t(`inspections.toasts.${kind === 'void' ? 'voided' : 'completed'}`, {
          name: row.docNo,
        }),
      });
      list.reload();
    } catch (next) {
      setActionError(errorText(next, t));
      list.reload();
    } finally {
      setBusyId(undefined);
      setVoidRow(undefined);
    }
  };
  const actRef = useRef(act);
  useEffect(() => {
    actRef.current = act;
  });
  // 小修片 A 第 3 条：列表行「完成检验」也先弹确认框；列表行不带明细，先读一次详情算判定与可入库数。
  const beginComplete = useCallback(async (row: InspectionSummary): Promise<void> => {
    setBusyId(row.id);
    setActionError(undefined);
    try {
      const detail = await client.detail(row.id);
      setCompleteTarget({ row, outcome: completionOutcomeOf(detail.lines) });
    } catch (next) {
      setActionError(errorText(next, t));
    } finally {
      setBusyId(undefined);
    }
  }, [client, t]);

  const columns = useMemo<ColumnDef<InspectionSummary>[]>(() => {
    const search = location.search;
    const base = (row: InspectionSummary) =>
      `/inspections/${encodeURIComponent(row.id)}`;
    const to = (row: InspectionSummary, segment?: string) => ({
      pathname: segment ? `${base(row)}/${segment}` : base(row),
      search,
    });
    const actions: ColumnDef<InspectionSummary> = {
      id: 'actions',
      header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
      cell: ({ row }: CellContext<InspectionSummary, unknown>) => {
        const one = row.original;
        return (
          <RowActions
            label={t('inspections.actionsFor', { name: one.docNo })}
            actions={[
              one.status === 'pending' && update.can
                ? {
                    key: 'edit',
                    label: t('inspections.actions.edit'),
                    render: <Link to={to(one, 'edit')} />,
                  }
                : null,
              one.status === 'pending' && complete.can
                ? {
                    key: 'complete',
                    label: t('inspections.actions.complete'),
                    disabled: busyId === one.id,
                    onClick: () => void beginComplete(one),
                  }
                : null,
              one.status === 'pending' && voiding.can
                ? {
                    key: 'void',
                    label: t('inspections.actions.void'),
                    destructive: true,
                    disabled: busyId === one.id,
                    onClick: () => setVoidRow(one),
                  }
                : null,
              // 完成后的单据只有查看；不提供删除。
              one.status !== 'pending'
                ? {
                    key: 'view',
                    label: t('inspections.actions.view'),
                    render: <Link to={to(one)} />,
                  }
                : null,
            ]}
          />
        );
      },
    };
    return [
      {
        id: 'docNo',
        header: t('inspections.fields.docNo'),
        cell: ({ row }) => (
          <RecordLink to={to(row.original)}>{row.original.docNo}</RecordLink>
        ),
      },
      {
        id: 'scene',
        header: t('inspections.fields.scene'),
        cell: ({ row }) => (
          <InspectionSceneBadge scene={row.original.scene ?? 'iqc'} />
        ),
      },
      {
        id: 'inspectionDate',
        header: t('inspections.fields.inspectionDate'),
        cell: ({ row }) => (
          <span className='tabular-nums'>{row.original.inspectionDate}</span>
        ),
      },
      {
        id: 'purchaseOrder',
        header: t('inspections.fields.purchaseOrder'),
        cell: ({ row }) => row.original.purchaseOrder?.orderNo || <Dash />,
      },
      {
        id: 'supplier',
        header: t('inspections.fields.supplier'),
        cell: ({ row }) => row.original.supplier?.name ?? <Dash />,
      },
      {
        id: 'inspector',
        header: t('inspections.fields.inspector'),
        cell: ({ row }) => row.original.inspector?.name ?? <Dash />,
      },
      {
        id: 'itemSummary',
        header: t('inspections.fields.itemSummary'),
        cell: ({ row }) => {
          const items = row.original.itemSummary ?? [];
          if (items.length === 0) return <Dash />;
          return (
            <span className='break-words'>
              {items.map((item) => `${item.code} ${item.name}`).join('、')}
            </span>
          );
        },
      },
      {
        id: 'createdBy',
        header: t('inspections.fields.createdBy'),
        cell: ({ row }) => row.original.createdBy?.name ?? <Dash />,
      },
      {
        id: 'remark',
        header: t('inspections.fields.remark'),
        cell: ({ row }) =>
          row.original.remark ? (
            <LongTextPreview label={t('inspections.fields.remark')} lines={2}>
              {row.original.remark}
            </LongTextPreview>
          ) : (
            <Dash />
          ),
      },
      {
        id: 'status',
        header: t('erp.fields.status'),
        cell: ({ row }) => <InspectionStatusBadge status={row.original.status} />,
      },
      actions,
    ];
  }, [
    t,
    location.search,
    update.can,
    complete.can,
    voiding.can,
    busyId,
    beginComplete,
  ]);

  const orderChoices: Choice[] = orders.map((order) => ({
    value: order.id,
    label: order.orderNo,
  }));
  const supplierMap = new Map<string, string>();
  for (const order of orders) {
    if (order.supplier) supplierMap.set(order.supplier.id, order.supplier.name);
  }
  const supplierChoices: Choice[] = [...supplierMap].map(([value, label]) => ({
    value, label,
  }));

  const skeleton = list.skeleton;
  return (
    <ListPage
      title={t('inspections.title')}
      description={t('inspections.description')}
      actions={
        <>
          {/* R-071 检验侧条目 6：检验结果的查询入口；数据与页面授权都走 inspectionOrders.view。 */}
          {view.can ? (
            <Button
              variant='outline'
              nativeButton={false}
              render={<Link to='/inspection-results' />}
            >
              <Search data-icon='inline-start' aria-hidden='true' />
              {t('inspections.resultsLink')}
            </Button>
          ) : undefined}
          {create.can ? (
            <NewInspectionLink
              to={`/inspections/new${location.search}`}
              label={t('inspections.actions.new')}
            />
          ) : undefined}
        </>
      }
    >
      <DataTable<InspectionSummary>
        rowLink={(row) => (skeleton ? undefined : `/inspections/${encodeURIComponent(row.original.id)}${location.search}`)}
        columns={
          skeleton
            ? skeletonColumns(columns, (row) => t('erp.list.loadingRow', { row }), true)
            : columns
        }
        data={skeleton ? skeletonRows<InspectionSummary>(SKELETON_ROW_COUNT) : list.rows}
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
        emptyMessage={t('inspections.empty')}
        emptyAction={
          create.can ? (
            <NewInspectionLink
              to={`/inspections/new${location.search}`}
              label={t('inspections.actions.new')}
            />
          ) : undefined
        }
        getColumnLabel={(column) => {
          const header = column.columnDef.header;
          return typeof header === 'string' ? header : column.id;
        }}
        renderCard={
          skeleton
            ? () => <RecordCardSkeleton />
            : (row, card) => (
                <RecordCard
                  to={{
                    pathname: `/inspections/${encodeURIComponent(row.original.id)}`,
                    search: location.search,
                  }}
                  title={row.original.docNo}
                  status={
                    <span className='flex flex-wrap items-center justify-end gap-1'>
                      <InspectionSceneBadge scene={row.original.scene ?? 'iqc'} />
                      <InspectionStatusBadge status={row.original.status} />
                    </span>
                  }
                  fields={[
                    {
                      label: t('inspections.fields.supplier'),
                      value: row.original.supplier?.name ?? <Dash />,
                    },
                    {
                      label: t('inspections.fields.purchaseOrder'),
                      value: row.original.purchaseOrder?.orderNo || <Dash />,
                    },
                    {
                      label: t('inspections.fields.inspectionDate'),
                      value: (
                        <span className='tabular-nums'>
                          {row.original.inspectionDate}
                        </span>
                      ),
                    },
                  ]}
                  actions={card.actions}
                />
              )
        }
        search={
          <ListSearch
            value={list.q}
            onSearch={list.setSearch}
            label={t('inspections.search')}
          />
        }
        toolbar={() => (
          <>
            <FilterToggle
              expanded={filtersOpen}
              applied={applied}
              onClick={() => setExpanded(!filtersOpen)}
            />
            <ResultCount count={list.total} />
          </>
        )}
        filterPanel={
          filtersOpen ? (
            <FilterRow>
              <SelectFilter
                label={t('inspections.filters.status')}
                value={list.filters.status ?? ''}
                options={STATUSES.map((status) => ({
                  value: status,
                  label: t(`inspections.status.${status}`),
                }))}
                onChange={(value) => list.setFilter('status', value)}
              />
              <SelectFilter
                label={t('inspections.filters.scene')}
                value={list.filters.scene ?? ''}
                options={SCENES.map((scene) => ({
                  value: scene,
                  label: t(`inspections.scene.${scene}`),
                }))}
                onChange={(value) => list.setFilter('scene', value)}
              />
              <SelectFilter
                label={t('inspections.filters.purchaseOrder')}
                value={list.filters.purchaseOrderId ?? ''}
                options={orderChoices}
                onChange={(value) => list.setFilter('purchaseOrderId', value)}
              />
              <PartnerFilter
                kind='supplier'
                label={t('inspections.filters.supplier')}
                value={list.filters.supplierId ?? ''}
                options={supplierChoices}
                onChange={(value) => list.setFilter('supplierId', value)}
              />
              <DateFilter
                label={t('inspections.filters.from')}
                value={list.filters.from ?? ''}
                onChange={(iso) => list.setFilter('from', iso)}
              />
              <DateFilter
                label={t('inspections.filters.to')}
                value={list.filters.to ?? ''}
                end
                onChange={(iso) => list.setFilter('to', iso)}
              />
            </FilterRow>
          ) : undefined
        }
      />
      {actionError ? (
        <p role='alert' className='text-sm text-destructive'>
          {actionError}
        </p>
      ) : null}
      <VoidReasonDialog
        open={voidRow !== undefined}
        summary={voidRow?.docNo ?? ''}
        error={actionError ? <span role='alert'>{actionError}</span> : undefined}
        busy={busyId !== undefined}
        onCancel={() => setVoidRow(undefined)}
        onConfirm={(reason) => {
          if (voidRow) void act('void', voidRow, reason);
        }}
      />
      <ConfirmDialog
        open={completeTarget !== undefined}
        title={t('inspections.completeConfirm.title', {
          name: completeTarget?.row.docNo ?? '',
        })}
        description={completeTarget ? t('inspections.completeConfirm.description', {
          verdict: t(`inspections.status.${completeTarget.outcome.status}`),
          qty: formatNumber(completeTarget.outcome.releasable, locale),
        }) : ''}
        confirmLabel={t('inspections.actions.complete')}
        busy={busyId !== undefined}
        onCancel={() => setCompleteTarget(undefined)}
        onConfirm={() => {
          if (!completeTarget) return;
          const target = completeTarget;
          setCompleteTarget(undefined);
          void act('complete', target.row);
        }}
      />
      <Outlet />
    </ListPage>
  );
}

/** 搜索、筛选、页码从详情回到列表时原样带回。 */
export { INSPECTIONS_LIST_KEYS };
