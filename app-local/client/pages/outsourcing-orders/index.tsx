import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { DataTable } from '#components/data-table';
import { ConfirmDialog } from '#components/erp/confirm';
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
import { errorText } from '#components/erp/messages';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';
import { Input } from '#components/ui/input';

import { useReferencePage, type PartnerOption } from '../orders/reference.js';
import { dateInputValue, endOfDay, formatDateTime, startOfDay } from '../stock/format.js';
import { OutsourcingClient, type OutsourcingSummary } from './client.js';
import { OutsourceStatusBadge } from './fields.js';
import { OUTSOURCING_LIST_KEYS, OUTSOURCING_RESOURCE } from './page-id.js';

const detailLink = (order: OutsourcingSummary): string =>
  `/outsourcing-orders/${encodeURIComponent(order.id)}`;

/** 委外加工单列表：状态、供应商、日期范围三个筛选；加工费不在列表里，也不画列。 */
export default function OutsourcingListPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const location = useLocation();
  const client = useMemo(() => new OutsourcingClient(api), [api]);
  const view = useCan({ resource: OUTSOURCING_RESOURCE, action: 'view' });
  const create = useCan({ resource: OUTSOURCING_RESOURCE, action: 'create' });
  const update = useCan({ resource: OUTSOURCING_RESOURCE, action: 'update' });
  const voiding = useCan({ resource: OUTSOURCING_RESOURCE, action: 'void' });
  const partners = useReferencePage<PartnerOption>('partners', view.can);
  const list = useEntityList<OutsourcingSummary>({
    path: 'outsourcing-orders',
    filterKeys: [...OUTSOURCING_LIST_KEYS],
    searchable: false,
    enabled: view.can,
    pending: view.isPending,
  });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [voidTarget, setVoidTarget] = useState<OutsourcingSummary>();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();

  const runVoid = async (order: OutsourcingSummary): Promise<void> => {
    setBusy(true);
    setActionError(undefined);
    try {
      await client.void(order.id);
      toaster.show({
        type: 'success',
        title: t('outsourcing.toasts.voided', { docNo: order.docNo }),
      });
      setVoidTarget(undefined);
      list.reload();
    } catch (error) {
      setActionError(errorText(error, t));
      setVoidTarget(undefined);
    } finally {
      setBusy(false);
    }
  };
  const runRef = useRef(runVoid);
  useEffect(() => {
    runRef.current = runVoid;
  });

  const columns = useMemo<ColumnDef<OutsourcingSummary>[]>(() => {
    const actions: ColumnDef<OutsourcingSummary> = {
      id: 'actions',
      header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
      cell: ({ row }: CellContext<OutsourcingSummary, unknown>) => {
        const order = row.original;
        if (order.status !== 'draft') return null;
        return (
          <RowActions
            label={t('erp.fields.actionsFor', { name: order.docNo })}
            actions={[
              update.can && {
                key: 'edit',
                label: t('erp.actions.edit'),
                render: (
                  <Link
                    to={{
                      pathname: `${detailLink(order)}/edit`,
                      search: location.search,
                    }}
                  />
                ),
              },
              voiding.can && {
                key: 'void',
                label: t('outsourcing.actions.void'),
                destructive: true,
                onClick: () => setVoidTarget(order),
              },
            ]}
          />
        );
      },
    };
    return [
      {
        id: 'docNo',
        header: t('outsourcing.columns.docNo'),
        cell: ({ row }) => (
          <RecordLink
            to={{ pathname: detailLink(row.original), search: location.search }}
          >
            {row.original.docNo}
          </RecordLink>
        ),
      },
      {
        id: 'partner',
        header: t('outsourcing.fields.partner'),
        cell: ({ row }) => row.original.partner.name,
      },
      {
        id: 'recordDate',
        header: t('outsourcing.fields.recordDate'),
        cell: ({ row }) => (
          <span className='tabular-nums'>{row.original.recordDate}</span>
        ),
      },
      {
        id: 'status',
        header: t('erp.fields.status'),
        cell: ({ row }) => (
          <OutsourceStatusBadge status={row.original.status} />
        ),
      },
      {
        id: 'createdAt',
        header: t('outsourcing.columns.createdAt'),
        cell: ({ row }) => (
          <span className='tabular-nums'>
            {formatDateTime(row.original.createdAt, locale)}
          </span>
        ),
      },
      ...(update.can || voiding.can ? [actions] : []),
    ];
  }, [t, locale, update.can, voiding.can, location.search]);

  const statusOptions = useMemo(
    () =>
      (['draft', 'issued', 'completed', 'void'] as const).map((status) => ({
        value: status,
        label: t(`outsourcing.status.${status}`),
      })),
    [t],
  );
  const partnerOptions = useMemo(
    () =>
      (partners.items ?? []).map((partner) => ({
        value: partner.id,
        label: partner.name,
        disabled: partner.status !== 'active',
      })),
    [partners.items],
  );
  const applied = Object.values(list.filters).filter(Boolean).length;
  const skeleton = list.skeleton;
  return (
    <ListPage
      title={t('outsourcing.title')}
      description={t('outsourcing.description')}
      actions={
        create.can ? (
          <NewButton
            to='/outsourcing-orders/new'
            label={t('outsourcing.actions.new')}
          />
        ) : undefined
      }
    >
      <DataTable<OutsourcingSummary>
        columns={
          skeleton
            ? skeletonColumns(
                columns,
                (row) => t('erp.list.loadingRow', { row }),
                update.can || voiding.can,
              )
            : columns
        }
        data={skeleton ? skeletonRows<OutsourcingSummary>(SKELETON_ROW_COUNT) : list.rows}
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
        emptyMessage={t('outsourcing.empty')}
        toolbar={() => (
          <FilterToggle
            expanded={filtersOpen}
            applied={applied}
            onClick={() => setFiltersOpen((open) => !open)}
          />
        )}
        filterPanel={
          filtersOpen ? (
            <FilterRow>
              <SelectFilter
                label={t('outsourcing.filters.status')}
                value={list.filters.status ?? ''}
                options={statusOptions}
                onChange={(value) => list.setFilter('status', value)}
              />
              <SelectFilter
                label={t('outsourcing.filters.partner')}
                value={list.filters.partnerId ?? ''}
                options={partnerOptions}
                onChange={(value) => list.setFilter('partnerId', value)}
              />
              <DateFilter
                label={t('outsourcing.filters.from')}
                value={dateInputValue(list.filters.from ?? '')}
                onChange={(text) => list.setFilter('from', startOfDay(text))}
              />
              <DateFilter
                label={t('outsourcing.filters.to')}
                value={dateInputValue(list.filters.to ?? '')}
                onChange={(text) => list.setFilter('to', endOfDay(text))}
              />
            </FilterRow>
          ) : undefined
        }
        summary={<ResultCount count={list.total} />}
      />
      <ConfirmDialog
        open={voidTarget !== undefined}
        title={t('outsourcing.voidTitle', { docNo: voidTarget?.docNo ?? '' })}
        description={t('outsourcing.voidDescription')}
        confirmLabel={t('outsourcing.actions.void')}
        error={actionError ? <span role='alert'>{actionError}</span> : undefined}
        busy={busy}
        onCancel={() => setVoidTarget(undefined)}
        onConfirm={() => {
          if (voidTarget) void runRef.current(voidTarget);
        }}
      />
      <Outlet />
    </ListPage>
  );
}

function DateFilter({
  label,
  value,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (text: string) => void;
}): ReactElement {
  return (
    <div className='flex w-44 flex-col gap-1.5'>
      <span className='text-sm font-medium'>{label}</span>
      {/* ui-component-exception: 沿用库存与盘点列表的原生日期输入，项目尚无日历组件依赖 */}
      <Input
        type='date'
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}
