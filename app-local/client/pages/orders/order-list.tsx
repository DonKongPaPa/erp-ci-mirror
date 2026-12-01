import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { DataTable } from '#components/data-table';
import { ConfirmDialog } from '#components/erp/confirm';
import { VoidReasonDialog } from '#components/erp/void-reason-dialog';
import {
  FilterRow,
  FilterToggle,
  ListPage,
  ListSearch,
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
import { dictChoices, useDictEntries, useOptionPage } from '#components/erp/options';
import { LegacySourceBadge } from '#components/erp/legacy-docs';
import { PartnerFilter } from '#components/erp/partner-filter';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';
import { useListData } from '#hooks/use-list-data';

import {
  OrdersClient,
  toOrder,
  type Order,
  type OrderResponse,
} from './client.js';
import { Dash, DateFilter, OrderStatusBadge } from './fields.js';
import type { OrderKindDef } from './kinds.js';
import { formatAmount, formatNumber } from './model.js';
import { useReferencePage, type PartnerOption } from './reference.js';

/**
 * 采购订单、销售订单的列表（《基座ERP前端设计》2.1、3.4、3.5）：一个搜索框搜单号、备注、往来单位名称，
 * 点「筛选」展开状态、往来单位、创建时间。单据列表默认是全部状态。
 * 端点的列表行不带明细与往来单位（设计第六节第 4 条），所以只画单号、单据日期、状态、备注。
 */
export function OrderListPage({
  def,
}: {
  readonly def: OrderKindDef;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const location = useLocation();
  const client = useMemo(() => new OrdersClient(api, def), [api, def]);
  const sales = def.id === 'sales';
  const partnerKey = def.id === 'purchase' ? 'supplierId' : 'customerId';
  const view = useCan({ resource: def.resource, action: 'view' });
  const create = useCan({ resource: def.resource, action: 'create' });
  const update = useCan({ resource: def.resource, action: 'update' });
  const cancel = useCan({ resource: def.resource, action: 'cancel' });
  const make = useCan({ resource: def.resource, action: def.makeAction });
  const price = useCan({ resource: def.resource, action: 'viewPrice' });
  const partnerView = useCan({
    resource: def.partnerResource,
    action: 'view',
  });
  const dictView = useCan({
    resource: { type: 'composite', id: 'bizDict' },
    action: 'view',
  });
  // 没有任何写权限的人整列操作都不画（设计 2.7）。
  const writable = update.can || cancel.can || make.can;

  // 端点回的是原始订单；列表行和详情一样过 toOrder，状态徽标才认得 received / shipped。
  const list = useEntityList<OrderResponse>({
    path: def.api,
    filterKeys: sales
      ? [
        partnerKey, 'status', 'from', 'to',
        // R-022 复刻补齐第 4 条：六个新筛选，可叠加。
        'handlerUserId', 'itemId', 'receiptStatus', 'invoiceStatus',
        'settlementCode', 'currencyCode',
      ]
      : [partnerKey, 'status', 'from', 'to'],
    enabled: view.can,
    pending: view.isPending,
  });
  const summary = useListData<{ pageTotal?: number; allTotal?: number; count: number }>(
    sales
      ? list.requestPath.replace(`${def.api}?`, `${def.api}/summary?`)
      : '',
    {
      active:
        sales &&
        view.can &&
        price.can &&
        !view.isPending &&
        !price.isPending,
    },
  );
  const people = useOptionPage<{ readonly userId: string; readonly name: string | null }>(
    'person-options',
    sales && view.can,
    20,
  );
  const items = useOptionPage<{
    readonly id: string; readonly code?: string; readonly name?: string;
  }>('items', sales && view.can);
  const settlements = useDictEntries('settlement', sales && dictView.can);
  const rows = useMemo(
    () => list.rows.map((raw) => toOrder(def, raw)),
    [list.rows, def],
  );
  const partners = useReferencePage<PartnerOption>(
    def.partnerKind === 'supplier' ? 'suppliers/options' : 'customers/options',
    partnerView.can,
  );
  const [expanded, setExpanded] = useState(false);
  const applied = [
    list.filters.status,
    list.filters[partnerKey],
    list.filters.from,
    list.filters.to,
    ...(sales
      ? [
        list.filters.handlerUserId,
        list.filters.itemId,
        list.filters.receiptStatus,
        list.filters.invoiceStatus,
        list.filters.settlementCode,
        list.filters.currencyCode,
      ]
      : []),
  ].filter(Boolean).length;
  // 默认收起；有筛选生效时点「筛选」也不收起，当前值一直看得见（T1.2）。
  const showFilters = expanded || applied > 0;
  const [cancelling, setCancelling] = useState<Order>();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();

  /** 行上的取消订单。草稿直接确认；已提交必填原因。被拒时把服务端那句话写在框里。 */
  const cancelOrder = async (order: Order, reason?: string): Promise<void> => {
    setBusy(true);
    setActionError(undefined);
    try {
      await client.cancel(order.id, reason);
      toaster.show({
        type: 'success',
        title: t(`${def.l}.cancelledToast`, { name: order.orderNo }),
      });
      setCancelling(undefined);
      list.reload();
    } catch (next) {
      setActionError(errorText(next, t));
      // 这一行可能已经不是加载时的状态：重新取一次。
      list.reload();
    } finally {
      setBusy(false);
    }
  };
  // 行上的操作调用最新的一份 cancelOrder；列定义保持是同一个引用，重新取数时不会重装操作格。
  const cancelRef = useRef(cancelOrder);
  useEffect(() => {
    cancelRef.current = cancelOrder;
  });

  const columns = useMemo<ColumnDef<Order>[]>(() => {
    // 链接带着列表的查询串：从详情、编辑回到列表时搜索、筛选、页码都在。
    const search = location.search;
    const base = (order: Order) =>
      `${def.path}/${encodeURIComponent(order.id)}`;
    const to = (order: Order, ...segments: string[]) => ({
      pathname: [base(order), ...segments].join('/'),
      search,
    });
    const money = (value: number | null | undefined): ReactElement =>
      value === null || value === undefined ? <Dash /> : (
        <span className='tabular-nums'>{formatAmount(value, locale)}</span>
      );
    const actions: ColumnDef<Order> = {
      id: 'actions',
      header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
      cell: ({ row }: CellContext<Order, unknown>) => {
        const order = row.original;
        return (
          <RowActions
            label={t('erp.fields.actionsFor', { name: order.orderNo })}
            actions={[
              order.status === 'draft' && update.can
                ? {
                    key: 'edit',
                    label: t('erp.actions.edit'),
                    render: <Link to={to(order, 'edit')} />,
                  }
                : null,
              (order.status === 'ordered' || order.status === 'partial') &&
              make.can
                ? {
                    key: 'make',
                    label: t(`${def.l}.actions.make`),
                    render: <Link to={to(order, def.makeSegment)} />,
                  }
                : null,
              (order.status === 'draft' || order.status === 'ordered') &&
              cancel.can
                ? {
                    key: 'cancel',
                    label: t('orderDocs.actions.cancelOrder'),
                    destructive: true,
                    onClick: () => setCancelling(order),
                  }
                : null,
            ]}
          />
        );
      },
    };
    return [
      {
        id: 'orderNo',
        header: t('orderDocs.fields.orderNo'),
        // 首列点开这一张单的子页，列表还在下面。
        cell: ({ row }) => (
          <span className='inline-flex min-w-0 items-center gap-2'>
            <RecordLink to={to(row.original)}>{row.original.orderNo}</RecordLink>
            <LegacySourceBadge sourceSystem={row.original.sourceSystem} />
          </span>
        ),
      },
      {
        id: 'orderDate',
        header: t('orderDocs.fields.orderDate'),
        cell: ({ row }) => (
          <span className='tabular-nums'>{row.original.orderDate}</span>
        ),
      },
      // R-022 复刻补齐第 4 条：销售列表补客户；采购列表的供应商仍只在详情回。
      ...(sales
        ? [{
          id: 'customer',
          header: t('salesOrders.fields.customer'),
          cell: ({ row }: CellContext<Order, unknown>) =>
            row.original.partner === null ? <Dash /> : (
              <span className='flex min-w-0 flex-col'>
                <span className='font-medium tabular-nums'>
                  {row.original.partner.code}
                </span>
                <span className='wrap-anywhere'>{row.original.partner.name}</span>
              </span>
            ),
        }]
        : []),
      {
        id: 'itemSummary',
        header: t('orderDocs.fields.itemSummary'),
        cell: ({ row }) => {
          const items = row.original.itemSummary ?? [];
          if (items.length === 0) return <Dash />;
          const shown = items.slice(0, 2).map((item) => item.name).join('、');
          const extra = items.length > 2
            ? t('orderDocs.itemsMore', { count: items.length - 2 })
            : '';
          return <span className='wrap-anywhere'>{shown}{extra}</span>;
        },
      },
      {
        id: 'latestDeliveryDate',
        header: t('orderDocs.fields.latestDeliveryDate'),
        cell: ({ row }) => row.original.latestDeliveryDate ?? <Dash />,
      },
      {
        id: 'project',
        header: t('orderDocs.fields.project'),
        cell: ({ row }) => row.original.projectLabel ?? row.original.projectCode ?? <Dash />,
      },
      // R-021 条目 8：数量列只给持 viewPrice 的会话；键不出现时不画列。
      ...(price.can
        ? [
            {
              id: 'totalQty',
              header: t('orderDocs.fields.totalQty'),
              cell: ({ row }: CellContext<Order, unknown>) =>
                row.original.totalQty === null || row.original.totalQty === undefined
                  ? <Dash />
                  : (
                      <span className='tabular-nums'>
                        {formatNumber(row.original.totalQty, locale)}
                      </span>
                    ),
            } satisfies ColumnDef<Order>,
          ]
        : []),
      // R-022 复刻补齐第 4 条：优惠前后金额、已收、已开票只在有 viewPrice 时出现。
      ...(sales && price.can
        ? [
            {
              id: 'taxIncludedTotal',
              header: t('salesOrders.fields.taxIncludedTotal'),
              cell: ({ row }: CellContext<Order, unknown>) => money(row.original.taxIncludedTotal),
            },
            {
              id: 'payableTotal',
              header: t('salesOrders.fields.payableTotal'),
              cell: ({ row }: CellContext<Order, unknown>) => money(row.original.payableTotal),
            },
            {
              id: 'paidAmount',
              header: t('salesOrders.fields.paidAmount'),
              cell: ({ row }: CellContext<Order, unknown>) => money(row.original.paidAmount),
            },
            {
              id: 'invoicedAmount',
              header: t('salesOrders.fields.invoicedAmount'),
              cell: ({ row }: CellContext<Order, unknown>) => money(row.original.invoicedAmount),
            },
          ]
        : []),
      // R-021 条目 8：采购列表金额列只给持 viewPrice 的会话；销售用上面的窄读列。
      ...(!sales && price.can
        ? [
            {
              id: 'taxIncludedTotal',
              header: t('orderDocs.fields.taxIncludedTotal'),
              cell: ({ row }: CellContext<Order, unknown>) =>
                row.original.taxIncludedTotal === null || row.original.taxIncludedTotal === undefined
                  ? <Dash />
                  : (
                      <span className='tabular-nums'>
                        {t('orderDocs.money', {
                          amount: formatAmount(row.original.taxIncludedTotal, locale),
                        })}
                      </span>
                    ),
            } satisfies ColumnDef<Order>,
            {
              id: 'payableTotal',
              header: t(`${def.l}.payableLabel`),
              cell: ({ row }: CellContext<Order, unknown>) =>
                row.original.payableTotal === null || row.original.payableTotal === undefined
                  ? <Dash />
                  : (
                      <span className='tabular-nums'>
                        {t('orderDocs.money', {
                          amount: formatAmount(row.original.payableTotal, locale),
                        })}
                      </span>
                    ),
            } satisfies ColumnDef<Order>,
          ]
        : []),
      ...(sales
        ? [
            {
              id: 'currencyCode',
              header: t('salesOrders.fields.currencyCode'),
              cell: ({ row }: CellContext<Order, unknown>) =>
                row.original.currencyCode === null || row.original.currencyCode === undefined
                  ? <Dash />
                  : row.original.currencyCode,
            },
          ]
        : []),
      {
        id: 'status',
        header: t('erp.fields.status'),
        cell: ({ row }) => <OrderStatusBadge def={def} order={row.original} />,
      },
      {
        id: 'remark',
        header: t('erp.fields.note'),
        cell: ({ row }) => row.original.remark || <Dash />,
      },
      ...(writable ? [actions] : []),
    ];
  }, [
    t,
    def,
    locale,
    location.search,
    update.can,
    cancel.can,
    make.can,
    writable,
    sales,
    price.can,
    setCancelling,
  ]);

  const skeleton = list.skeleton;
  return (
    <ListPage
      title={t(`${def.l}.title`)}
      description={t(`${def.l}.description`)}
      actions={
        create.can ? (
          <NewButton
            to={`${def.path}/new${location.search}`}
            label={t(`${def.l}.newTitle`)}
          />
        ) : undefined
      }
    >
      <DataTable<Order>
        columns={
          skeleton
            ? skeletonColumns(
                columns,
                (row) => t('erp.list.loadingRow', { row }),
                writable,
              )
            : columns
        }
        data={skeleton ? skeletonRows<Order>(SKELETON_ROW_COUNT) : rows}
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
        emptyMessage={t(`${def.l}.empty`)}
        search={
          <ListSearch
            value={list.q}
            onSearch={list.setSearch}
            label={t(`${def.l}.searchLabel`)}
          />
        }
        toolbar={() => (
          <>
            <FilterToggle
              expanded={showFilters}
              applied={applied}
              onClick={() => setExpanded(!showFilters)}
            />
            <ResultCount count={list.total} />
          </>
        )}
        filterPanel={
          showFilters ? (
            <FilterRow>
              <SelectFilter
                label={t('orderDocs.filters.status')}
                value={list.filters.status ?? ''}
                options={def.statuses.map((status) => ({
                  value: status.api,
                  label: t(`${def.l}.status.${status.value}`),
                }))}
                onChange={(value) => list.setFilter('status', value)}
              />
              {partnerView.can ? (
                <PartnerFilter
                  kind={def.partnerKind}
                  label={t(`${def.l}.partnerLabel`)}
                  value={list.filters[partnerKey] ?? ''}
                  options={(partners.items ?? []).map((partner) => ({
                    value: partner.id,
                    label: partner.name,
                  }))}
                  onChange={(value) => list.setFilter(partnerKey, value)}
                />
              ) : null}
              <DateRangeFilters
                from={list.filters.from ?? ''}
                to={list.filters.to ?? ''}
                onFrom={(iso) => list.setFilter('from', iso)}
                onTo={(iso) => list.setFilter('to', iso)}
              />
              {/* R-022 复刻补齐第 4 条：销售的六个新筛选；采购侧不画、查询串也不带。 */}
              {sales ? (
                <>
                  <SelectFilter
                    label={t('salesOrders.filters.handler')}
                    value={list.filters.handlerUserId ?? ''}
                    options={(people.items ?? []).map((person) => ({
                      value: person.userId,
                      label: person.name ?? person.userId,
                    }))}
                    onChange={(value) => list.setFilter('handlerUserId', value)}
                  />
                  <SelectFilter
                    label={t('salesOrders.filters.item')}
                    value={list.filters.itemId ?? ''}
                    options={(items.items ?? []).map((item) => ({
                      value: item.id,
                      label: item.code
                        ? `${item.code} ${item.name ?? ''}`
                        : item.name ?? item.id,
                    }))}
                    onChange={(value) => list.setFilter('itemId', value)}
                  />
                  <SelectFilter
                    label={t('salesOrders.filters.receiptStatus')}
                    value={list.filters.receiptStatus ?? ''}
                    options={(['none', 'partial', 'done'] as const).map((status) => ({
                      value: status,
                      label: t(`salesOrders.receiptStatus.${status}`),
                    }))}
                    onChange={(value) => list.setFilter('receiptStatus', value)}
                  />
                  <SelectFilter
                    label={t('salesOrders.filters.invoiceStatus')}
                    value={list.filters.invoiceStatus ?? ''}
                    options={(['none', 'partial', 'done'] as const).map((status) => ({
                      value: status,
                      label: t(`salesOrders.invoiceStatus.${status}`),
                    }))}
                    onChange={(value) => list.setFilter('invoiceStatus', value)}
                  />
                  {dictView.can ? (
                    <SelectFilter
                      label={t('salesOrders.filters.settlement')}
                      value={list.filters.settlementCode ?? ''}
                      options={dictChoices(settlements.items)}
                      onChange={(value) => list.setFilter('settlementCode', value)}
                    />
                  ) : null}
                  <SelectFilter
                    label={t('salesOrders.filters.currency')}
                    value={list.filters.currencyCode ?? ''}
                    options={[{
                      value: 'CNY',
                      label: t('salesOrders.currency.CNY'),
                    }]}
                    onChange={(value) => list.setFilter('currencyCode', value)}
                  />
                </>
              ) : null}
            </FilterRow>
          ) : undefined
        }
      />
      {/* R-022 复刻补齐第 4 条：本页合计 / 全部合计随筛选变化；没有 viewPrice 时整行不画。 */}
      {sales && price.can ? (
        <div
          data-testid='sales-order-totals'
          className='flex flex-wrap items-center justify-end gap-x-6 gap-y-2 text-sm text-muted-foreground'
        >
          <span>
            {t('salesOrders.footer.pageTotal', {
              amount: summary.data?.pageTotal === undefined
                ? '—'
                : formatAmount(summary.data.pageTotal, locale),
            })}
          </span>
          <span>
            {t('salesOrders.footer.allTotal', {
              amount: summary.data?.allTotal === undefined
                ? '—'
                : formatAmount(summary.data.allTotal, locale),
            })}
          </span>
          <span>
            {t('salesOrders.footer.count', {
              count: summary.data?.count ?? list.total,
            })}
          </span>
        </div>
      ) : null}
      {/* 草稿放弃没有业务后果，直接确认；已提交订单取消走共享对话框，原因必填。 */}
      <ConfirmDialog
        open={cancelling?.status === 'draft'}
        title={t(`${def.l}.cancelTitle`, {
          name: cancelling?.orderNo ?? '',
        })}
        description={t(`${def.l}.cancelDescription`)}
        confirmLabel={t('orderDocs.actions.cancelOrder')}
        error={
          actionError ? <span role='alert'>{actionError}</span> : undefined
        }
        busy={busy}
        onCancel={() => setCancelling(undefined)}
        onConfirm={() => {
          if (cancelling) void cancelRef.current(cancelling);
        }}
      />
      <VoidReasonDialog
        open={cancelling !== undefined && cancelling.status !== 'draft'}
        summary={cancelling?.orderNo ?? ''}
        busy={busy}
        error={
          actionError ? <span role='alert'>{actionError}</span> : undefined
        }
        onCancel={() => setCancelling(undefined)}
        onConfirm={(reason) => {
          if (cancelling) void cancelRef.current(cancelling, reason);
        }}
      />
      {/* 新建与详情的子页、生成出入库单的对话框从这里出来。 */}
      <Outlet />
    </ListPage>
  );
}

function DateRangeFilters({
  from,
  to,
  onFrom,
  onTo,
}: {
  readonly from: string;
  readonly to: string;
  readonly onFrom: (iso: string) => void;
  readonly onTo: (iso: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <>
      <DateFilter
        label={t('orderDocs.filters.createdFrom')}
        value={from}
        onChange={onFrom}
      />
      <DateFilter
        label={t('orderDocs.filters.createdTo')}
        value={to}
        end
        onChange={onTo}
      />
    </>
  );
}
