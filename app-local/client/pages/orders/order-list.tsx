import { useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type {
  CellContext,
  ColumnDef,
  HeaderContext,
  OnChangeFn,
  VisibilityState,
} from '@tanstack/react-table';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';

import {
  DataTable,
  DataTableColumnHeader,
  DataTableViewOptions,
} from '#components/data-table';
import { ConfirmDialog } from '#components/erp/confirm';
import { DataError } from '#components/erp/data-error';
import { ListImportExport } from '#components/erp/list-import-export';
import type { ExportColumn } from '#components/erp/list-import-export-csv';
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
import { dictChoices, useDictEntries, useOptionPage, usePersonOption } from '#components/erp/options';
import { PersonSelectFilter } from '#components/erp/person-select';
import { LegacySourceBadge } from '#components/erp/legacy-docs';
import { PartnerFilter } from '#components/erp/partner-filter';
import { RecordCard, RecordCardSkeleton } from '#components/erp/record-card';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';
import { StatusBadge } from '#components/status-badge';
import { Checkbox } from '#components/ui/checkbox';
import { useListData } from '#hooks/use-list-data';
import { useListLocation } from '#hooks/use-list-location';

import { OrderBatchActions } from './order-batch.js';
import {
  OrdersClient,
  toOrder,
  type Order,
  type OrderResponse,
} from './client.js';

/** RS-SAL-019：列配置只记隐藏列 id，键带列表标识；关掉浏览器标签后 sessionStorage 自动失效。 */
const SALES_COLUMNS_KEY = 'nocobase:sales-orders:columns';
/** RS-SAL-019②：与服务端 zod 枚举同名；只放表头有真实列的三列，采购端点没有排序参数。 */
const SALES_SORT_COLUMNS = ['orderNo', 'orderDate', 'payableTotal'] as const;

function readHiddenColumns(): readonly string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.sessionStorage.getItem(SALES_COLUMNS_KEY);
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((one) => typeof one === 'string')
      ? parsed
      : [];
  } catch {
    return [];
  }
}
import { Dash, DateFilter, OrderStatusBadge } from './fields.js';
import type { OrderKindDef } from './kinds.js';
import { formatAmount, formatNumber, round4 } from './model.js';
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
  const navigate = useNavigate();
  const client = useMemo(() => new OrdersClient(api, def), [api, def]);
  const sales = def.id === 'sales';
  // RS-SAL-019：列勾选存在本次会话，不写 localStorage，也不落后端偏好。
  const [hiddenColumns, setHiddenColumns] = useState<readonly string[]>(
    readHiddenColumns,
  );
  useEffect(() => {
    if (!sales) return;
    try {
      window.sessionStorage.setItem(
        SALES_COLUMNS_KEY,
        JSON.stringify(hiddenColumns),
      );
    } catch {
      // 隐私模式下写不进去；本次会话里仍然生效。
    }
  }, [sales, hiddenColumns]);
  const columnVisibility = useMemo<VisibilityState>(
    () => Object.fromEntries(hiddenColumns.map((id) => [id, false])),
    [hiddenColumns],
  );
  const onColumnVisibilityChange = useCallback<OnChangeFn<VisibilityState>>(
    (updater) => {
      const next = typeof updater === 'function'
        ? updater(columnVisibility)
        : updater;
      setHiddenColumns(
        Object.entries(next)
          .filter(([, visible]) => visible === false)
          .map(([id]) => id),
      );
    },
    [columnVisibility],
  );
  const partnerKey = def.id === 'purchase' ? 'supplierId' : 'customerId';
  const view = useCan({ resource: def.resource, action: 'view' });
  const create = useCan({ resource: def.resource, action: 'create' });
  const update = useCan({ resource: def.resource, action: 'update' });
  const cancel = useCan({ resource: def.resource, action: 'cancel' });
  const make = useCan({ resource: def.resource, action: def.makeAction });
  const price = useCan({ resource: def.resource, action: 'viewPrice' });
  // RS-SAL-017：三个批量动作各按自己的写权限显隐；仓库窄读只用于出库时选仓库。
  const saleInvoiceCreate = useCan({
    resource: { type: 'composite', id: 'saleInvoiceRecords' },
    action: 'create',
  });
  const incomeCreate = useCan({
    resource: { type: 'composite', id: 'incomeRecords' },
    action: 'create',
  });
  const warehouseView = useCan({
    resource: { type: 'composite', id: 'inventory' },
    action: 'warehouseView',
  });
  const partnerView = useCan({
    resource: def.partnerResource,
    action: 'view',
  });
  const dictView = useCan({
    resource: { type: 'composite', id: 'bizDict' },
    action: 'view',
  });
  // 没有任何写权限的人整列操作都不画（设计 2.7）。RS-SAL-016：只给销售侧有 create 的人多一个复制。
  const writable = update.can || cancel.can || make.can || (sales && create.can);
  // 采购列表不画勾选：旧系统的批量下游动作只挂在销售订单列表上。
  const canBatch = sales &&
    (make.can || saleInvoiceCreate.can || incomeCreate.can);

  // 端点回的是原始订单；列表行和详情一样过 toOrder，状态徽标才认得 received / shipped。
  const list = useEntityList<OrderResponse>({
    path: def.api,
    filterKeys: sales
      ? [
        partnerKey, 'status', 'from', 'to',
        // R-022 复刻补齐第 4 条：六个新筛选，可叠加。
        'handlerUserId', 'itemId', 'receiptStatus', 'invoiceStatus',
        'settlementCode', 'currencyCode', 'salesPartyCode', 'customerConfirmed',
      ]
      : [partnerKey, 'status', 'from', 'to'],
    enabled: view.can,
    pending: view.isPending,
    sortColumns: sales ? SALES_SORT_COLUMNS : [],
  });
  const skeleton = list.skeleton;
  // 页脚合计跟着列表的覆盖状态走：列表被新建/详情子页盖住时暂停，回到列表重取。
  const listLocation = useListLocation();
  const summary = useListData<{ pageTotal?: number; allTotal?: number; count: number }>(
    sales
      ? list.requestPath.replace(`${def.api}?`, `${def.api}/summary?`)
      : '',
    {
      active:
        sales &&
        listLocation.active &&
        view.can &&
        price.can &&
        !view.isPending &&
        !price.isPending,
      retry: 1,
    },
  );
  /** 合计与列表一起重取：取消、复制、批量动作与重试都走这里。 */
  const reloadList = (): void => {
    list.reload();
    summary.reload();
  };
  const items = useOptionPage<{
    readonly id: string; readonly code?: string; readonly name?: string;
  }>('items', sales && view.can);
  // D-149：刷新后地址栏只剩标识，按标识取一次姓名回显，不再枚举名单。
  const handler = usePersonOption(
    list.filters.handlerUserId ?? '',
    sales && view.can,
  );
  const settlements = useDictEntries('settlement', sales && dictView.can);
  // RS-SAL-004：销售方筛选取同一本业务字典。
  const salesParties = useDictEntries('sales_party', sales && dictView.can);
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
        list.filters.salesPartyCode,
        list.filters.customerConfirmed,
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
      reloadList();
    } catch (next) {
      setActionError(errorText(next, t));
      // 这一行可能已经不是加载时的状态：重新取一次。
      reloadList();
    } finally {
      setBusy(false);
    }
  };
  /** RS-SAL-016：行末复制，调服务端复制端点生成一张新草稿，再进这张新单的详情。 */
  const copyOrder = async (order: Order): Promise<void> => {
    setBusy(true);
    setActionError(undefined);
    try {
      const created = await client.copy(order.id);
      toaster.show({
        type: 'success',
        title: t('salesOrders.createdToast', { name: created.orderNo }),
      });
      reloadList();
      await navigate(
        {
          pathname: `${def.path}/${encodeURIComponent(created.id)}`,
          search: location.search,
        },
        { replace: true },
      );
    } catch (next) {
      setActionError(errorText(next, t));
      reloadList();
    } finally {
      setBusy(false);
    }
  };
  // 行上的操作调用最新的一份；列定义保持是同一个引用，重新取数时不会重装操作格。
  const cancelRef = useRef(cancelOrder);
  const copyRef = useRef(copyOrder);
  useEffect(() => {
    cancelRef.current = cancelOrder;
    copyRef.current = copyOrder;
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
    const qty = (value: number | null | undefined): ReactElement =>
      value === null || value === undefined ? <Dash /> : (
        <span className='tabular-nums'>{formatNumber(value, locale)}</span>
      );
    const actions: ColumnDef<Order> = {
      // ui-component-exception: 1280 宽下内容区只有 953px，订单表需 1568px、溢出 615px，操作列在屏幕外；按 UX 阶段 3 设计固定在右侧，未溢出的列表不受影响（T1.5）。
      id: 'actions',
      meta: { sticky: 'right' },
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
              // RS-SAL-016：只有销售侧有 create 的会话看得到「复制」；已取消的单不给复制。
              sales && create.can && order.status !== 'cancelled'
                ? {
                    key: 'copy',
                    label: t('orderDocs.actions.copy'),
                    disabled: busy,
                    onClick: () => void copyRef.current(order),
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
    const select: ColumnDef<Order> = {
      id: 'select',
      // 有勾选列时它就是第一列，固定左侧的是它而不是单号列。
      meta: { sticky: 'left' },
      header: ({ table }) => (
        <Checkbox
          aria-label={t('salesOrders.batch.selectAll')}
          checked={table.getIsAllPageRowsSelected()}
          onCheckedChange={(checked) => table.toggleAllPageRowsSelected(checked === true)}
        />
      ),
      cell: ({ row }: CellContext<Order, unknown>) => (
        <Checkbox
          aria-label={t('salesOrders.batch.selectOrder', { name: row.original.orderNo })}
          checked={row.getIsSelected()}
          onCheckedChange={(checked) => row.toggleSelected(checked === true)}
        />
      ),
    };
    return [
      // RS-SAL-017：勾选列只在有任一批量写权限、且不是骨架态时出现。
      ...(canBatch && !skeleton ? [select] : []),
      {
        id: 'orderNo',
        // 只有没有勾选列时单号才是第一列；否则固定左侧的是勾选列，单号跟着表格滚。
        meta: canBatch && !skeleton ? undefined : { sticky: 'left' },
        // TanStack 只有拿到 accessorFn 才承认这列可排；真正排序仍交给服务端。
        accessorFn: (order: Order) => order.orderNo,
        header: sales
          ? ({ column }) => (
              <DataTableColumnHeader column={column} title={t('orderDocs.fields.orderNo')} />
            )
          : t('orderDocs.fields.orderNo'),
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
        accessorFn: (order: Order) => order.orderDate,
        header: sales
          ? ({ column }) => (
              <DataTableColumnHeader column={column} title={t('orderDocs.fields.orderDate')} />
            )
          : t('orderDocs.fields.orderDate'),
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
        }, {
          // R-134：客户确认列，已确认 / 未登记；筛选见下面的 customerConfirmed。
          id: 'customerConfirmed',
          header: t('salesOrders.fields.customerConfirmation'),
          cell: ({ row }: CellContext<Order, unknown>) =>
            row.original.customerConfirmedAt ? (
              <StatusBadge size='sm' tone='success'>
                {t('salesOrders.customerConfirm.confirmed')}
              </StatusBadge>
            ) : (
              <span className='text-sm text-muted-foreground'>
                {t('salesOrders.customerConfirm.unregistered')}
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
      // R-022 补记：已发 / 退货 / 净发三个数放在靠前的位置，桌面首屏就能看到。
      ...(sales
        ? [
            {
              id: 'shippedQty',
              header: t('orderDocs.fields.shippedQty'),
              cell: ({ row }: CellContext<Order, unknown>) => qty(row.original.shippedQty),
            },
            {
              id: 'returnedQty',
              header: t('orderDocs.fields.returnedQty'),
              cell: ({ row }: CellContext<Order, unknown>) => qty(row.original.returnedQty),
            },
            {
              id: 'netShippedQty',
              header: t('orderDocs.fields.netShippedQty'),
              cell: ({ row }: CellContext<Order, unknown>) =>
                row.original.shippedQty === null || row.original.shippedQty === undefined ||
                row.original.returnedQty === null || row.original.returnedQty === undefined
                  ? <Dash />
                  : qty(round4(row.original.shippedQty - row.original.returnedQty)),
            },
          ]
        : []),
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
              accessorFn: (order: Order) => order.payableTotal,
              header: ({ column }: HeaderContext<Order, unknown>) => (
                <DataTableColumnHeader
                  column={column}
                  title={t('salesOrders.fields.payableTotal')}
                />
              ),
              cell: ({ row }: CellContext<Order, unknown>) => money(row.original.payableTotal),
            },
            {
              id: 'receivedAmount',
              header: t('salesOrders.paidLabel'),
              cell: ({ row }: CellContext<Order, unknown>) => money(row.original.receivedAmount),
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
                        {formatAmount(row.original.taxIncludedTotal, locale)}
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
                        {formatAmount(row.original.payableTotal, locale)}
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
    create.can,
    busy,
    writable,
    sales,
    price.can,
    canBatch,
    skeleton,
    setCancelling,
  ]);

  // RS-SAL-015：导出当前页已加载的行。列与上面的表格列同顺序、同表头；行末操作列不是数据，不导出。
  // 条件列跟着同一组权限与销售/采购判定走，没有订单导入通道，canImport 恒为 false。
  const exportColumns = useMemo<ExportColumn<Order>[]>(() => [
    { key: 'orderNo', label: t('orderDocs.fields.orderNo'), value: (row) => row.orderNo },
    { key: 'orderDate', label: t('orderDocs.fields.orderDate'), value: (row) => row.orderDate },
    ...(sales
      ? [{
        key: 'customer',
        label: t('salesOrders.fields.customer'),
        value: (row: Order) =>
          row.partner === null ? '' : `${row.partner.code} ${row.partner.name}`,
      }, {
        key: 'customerConfirmed',
        label: t('salesOrders.fields.customerConfirmation'),
        value: (row: Order) =>
          row.customerConfirmedAt
            ? t('salesOrders.customerConfirm.confirmed')
            : t('salesOrders.customerConfirm.unregistered'),
      }]
      : []),
    {
      key: 'itemSummary',
      label: t('orderDocs.fields.itemSummary'),
      value: (row) => row.itemSummary?.map((item) => item.name).join(' / '),
    },
    {
      key: 'latestDeliveryDate',
      label: t('orderDocs.fields.latestDeliveryDate'),
      value: (row) => row.latestDeliveryDate,
    },
    // R-022 退货口径：列表新增的已发 / 退货 / 净发三列同步进导出（合并 #1083 后补）。
    ...(sales
      ? [
          {
            key: 'shippedQty',
            label: t('orderDocs.fields.shippedQty'),
            value: (row: Order) => row.shippedQty ?? null,
          },
          {
            key: 'returnedQty',
            label: t('orderDocs.fields.returnedQty'),
            value: (row: Order) => row.returnedQty ?? null,
          },
          {
            key: 'netShippedQty',
            label: t('orderDocs.fields.netShippedQty'),
            value: (row: Order) =>
              row.shippedQty === null || row.shippedQty === undefined ||
              row.returnedQty === null || row.returnedQty === undefined
                ? null
                : round4(row.shippedQty - row.returnedQty),
          },
        ]
      : []),
    {
      key: 'project',
      label: t('orderDocs.fields.project'),
      value: (row) => row.projectLabel ?? row.projectCode,
    },
    ...(price.can
      ? [{
        key: 'totalQty',
        label: t('orderDocs.fields.totalQty'),
        value: (row: Order) => row.totalQty,
      }]
      : []),
    ...(sales && price.can
      ? [
          {
            key: 'taxIncludedTotal',
            label: t('salesOrders.fields.taxIncludedTotal'),
            value: (row: Order) => row.taxIncludedTotal,
          },
          {
            key: 'payableTotal',
            label: t('salesOrders.fields.payableTotal'),
            value: (row: Order) => row.payableTotal,
          },
          {
            key: 'receivedAmount',
            label: t('salesOrders.paidLabel'),
            value: (row: Order) => row.receivedAmount,
          },
          {
            key: 'invoicedAmount',
            label: t('salesOrders.fields.invoicedAmount'),
            value: (row: Order) => row.invoicedAmount,
          },
        ]
      : []),
    ...(!sales && price.can
      ? [
          {
            key: 'taxIncludedTotal',
            label: t('orderDocs.fields.taxIncludedTotal'),
            value: (row: Order) => row.taxIncludedTotal,
          },
          {
            key: 'payableTotal',
            label: t(`${def.l}.payableLabel`),
            value: (row: Order) => row.payableTotal,
          },
        ]
      : []),
    ...(sales
      ? [{
        key: 'currencyCode',
        label: t('salesOrders.fields.currencyCode'),
        value: (row: Order) => row.currencyCode,
      }]
      : []),
    { key: 'status', label: t('erp.fields.status'), value: (row) => row.status },
    { key: 'remark', label: t('erp.fields.note'), value: (row) => row.remark },
  ], [t, def, sales, price.can]);

  return (
    <ListPage
      title={t(`${def.l}.title`)}
      description={t(`${def.l}.description`)}
      actions={
        <div className='flex flex-wrap items-center gap-2'>
          {create.can ? (
            <NewButton
              to={`${def.path}/new${location.search}`}
              label={t(`${def.l}.newTitle`)}
            />
          ) : null}
          {view.can ? (
            <ListImportExport
              // RS-PUR-020：两页共用组件，导出文件名按订单种类走；IMPORT_KINDS 没有采购订单，只导出。
              kind={sales ? 'salesOrders' : 'purchaseOrders'}
              columns={exportColumns}
              rows={rows}
              canImport={false}
              disabled={list.loading}
            />
          ) : null}
        </div>
      }
    >
      <DataTable<Order>
        rowLink={(row) => (skeleton ? undefined : `${def.path}/${encodeURIComponent(row.original.id)}${location.search}`)}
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
        // 排序必须交给服务端：浏览器只排当前页会漏掉别页的行。
        manualSorting
        sortingState={list.sortingState}
        onSortingChange={list.onSortingChange}
        rowCount={list.total}
        paginationState={list.paginationState}
        onPaginationChange={list.onPaginationChange}
        pageSizeOptions={list.pageSizeOptions}
        pageSize={20}
        sortableColumns={list.sortableColumns}
        columnVisibilityState={sales ? columnVisibility : undefined}
        onColumnVisibilityChange={sales ? onColumnVisibilityChange : undefined}
        loading={list.loading}
        loadingIdentity={list.requestPath}
        listState={skeleton ? undefined : list.listState}
        onRetry={reloadList}
        onClearFilters={list.clearFilters}
        filtered={list.filtered}
        pagination={!skeleton}
        showSelectedCount={false}
        emptyMessage={t(`${def.l}.empty`)}
        renderCard={
          sales
            ? (row, card) =>
                skeleton ? (
                  <RecordCardSkeleton />
                ) : (
                  <RecordCard
                    to={{
                      pathname: `${def.path}/${encodeURIComponent(row.original.id)}`,
                      search: location.search,
                    }}
                    title={row.original.orderNo}
                    status={
                      <OrderStatusBadge def={def} order={row.original} />
                    }
                    fields={[
                      {
                        label: t('salesOrders.fields.customer'),
                        value: row.original.partner?.name ?? <Dash />,
                      },
                      ...(row.original.customerConfirmedAt === undefined
                        ? []
                        : [{
                            label: t('salesOrders.fields.customerConfirmation'),
                            value: row.original.customerConfirmedAt ? (
                              <StatusBadge size='sm' tone='success'>
                                {t('salesOrders.customerConfirm.confirmed')}
                              </StatusBadge>
                            ) : (
                              t('salesOrders.customerConfirm.unregistered')
                            ),
                          }]),
                      ...(price.can
                        ? [
                            {
                              label: t('salesOrders.fields.payableTotal'),
                              value:
                                row.original.payableTotal === null ||
                                row.original.payableTotal === undefined ? (
                                  <Dash />
                                ) : (
                                  <span className='tabular-nums'>
                                    {formatAmount(
                                      row.original.payableTotal,
                                      locale,
                                    )}
                                  </span>
                                ),
                            },
                          ]
                        : []),
                      {
                        label: t('orderDocs.shipProgress'),
                        value: (
                          <span className='flex min-w-0 flex-wrap gap-x-2 gap-y-0.5 tabular-nums'>
                            <span>
                              {`${t('orderDocs.fields.shippedQty')} ${row.original.shippedQty === null || row.original.shippedQty === undefined ? '—' : formatNumber(row.original.shippedQty, locale)}`}
                            </span>
                            <span>
                              {`${t('orderDocs.fields.returnedQty')} ${row.original.returnedQty === null || row.original.returnedQty === undefined ? '—' : formatNumber(row.original.returnedQty, locale)}`}
                            </span>
                            <span>
                              {`${t('orderDocs.fields.netShippedQty')} ${
                                row.original.shippedQty === null || row.original.shippedQty === undefined ||
                                row.original.returnedQty === null || row.original.returnedQty === undefined
                                  ? '—'
                                  : formatNumber(round4(row.original.shippedQty - row.original.returnedQty), locale)
                              }`}
                            </span>
                          </span>
                        ),
                      },
                    ]}
                    actions={card.actions}
                  />
                )
            : undefined
        }
        search={
          <ListSearch
            value={list.q}
            onSearch={list.setSearch}
            label={t(`${def.l}.searchLabel`)}
          />
        }
        toolbar={(table) => {
          const selected = canBatch
            ? table.getSelectedRowModel().rows.map((row) => row.original)
            : [];
          return (
            <>
              <FilterToggle
                expanded={showFilters}
                applied={applied}
                onClick={() => setExpanded(!showFilters)}
              />
              <ResultCount count={list.total} />
              {canBatch ? (
                <OrderBatchActions
                  orders={selected}
                  client={client}
                  canIssue={make.can}
                  canInvoice={saleInvoiceCreate.can}
                  canReceipt={incomeCreate.can}
                  canWarehouse={warehouseView.can}
                  onDone={() => {
                    table.resetRowSelection();
                    reloadList();
                  }}
                  onSettled={(succeededIds) => {
                    // 局部失败：只撤掉已成功建单的那几张，失败的单据仍留勾选供重试。
                    // 服务端草稿单也算「已发」，若保留成功的勾选，用户再点一次会重复建单。
                    table.setRowSelection(Object.fromEntries(
                      selected
                        .map((order) => order.id)
                        .filter((id) => !succeededIds.includes(id))
                        .map((id) => [id, true]),
                    ));
                  }}
                />
              ) : null}
              {sales ? (
                <DataTableViewOptions
                  table={table}
                  getColumnLabel={(column) =>
                    typeof column.columnDef.header === 'string'
                      ? column.columnDef.header
                      : column.id === 'orderDate'
                        ? t('orderDocs.fields.orderDate')
                        : column.id === 'payableTotal'
                          ? t('salesOrders.fields.payableTotal')
                          : column.id
                  }
                  alwaysVisibleIds={['orderNo', 'actions']}
                />
              ) : null}
            </>
          );
        }}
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
                  <PersonSelectFilter
                    label={t('salesOrders.filters.handler')}
                    value={list.filters.handlerUserId ?? ''}
                    enabled={view.can}
                    selected={handler ?? null}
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
                    <>
                      <SelectFilter
                        label={t('salesOrders.filters.settlement')}
                        value={list.filters.settlementCode ?? ''}
                        options={dictChoices(settlements.items)}
                        onChange={(value) => list.setFilter('settlementCode', value)}
                      />
                      <SelectFilter
                        label={t('salesOrders.filters.salesParty')}
                        value={list.filters.salesPartyCode ?? ''}
                        options={dictChoices(salesParties.items)}
                        onChange={(value) => list.setFilter('salesPartyCode', value)}
                      />
                    </>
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
                  <SelectFilter
                    label={t('salesOrders.filters.customerConfirmed')}
                    value={list.filters.customerConfirmed ?? ''}
                    options={(['yes', 'no'] as const).map((status) => ({
                      value: status,
                      label: t(
                        status === 'yes'
                          ? 'salesOrders.customerConfirm.confirmed'
                          : 'salesOrders.customerConfirm.unregistered',
                      ),
                    }))}
                    onChange={(value) => list.setFilter('customerConfirmed', value)}
                  />
                </>
              ) : null}
            </FilterRow>
          ) : undefined
        }
      />
      {/* R-022 复刻补齐第 4 条：本页合计 / 全部合计随筛选变化；没有 viewPrice 时整行不画。 */}
      {sales && price.can ? (
        <>
          <DataError error={summary.error} onRetry={summary.reload} />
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
            {/* D-215：合计与条数按 R022-03 裁决排除已取消；标注就写在合计行里。 */}
            <span>{t('salesOrders.footer.exceptCancelled')}</span>
          </div>
        </>
      ) : null}
      {/* 草稿放弃没有业务后果，直接确认；已提交订单取消走共享对话框，原因必填。 */}
      <ConfirmDialog
        open={cancelling?.status === 'draft'}
        title={t(`${def.l}.cancelTitle`, {
          name: cancelling?.orderNo ?? '',
        })}
        description={
          cancelling?.purchaseRequestId ? (
            <>
              <span>{t(`${def.l}.cancelDescription`)}</span>
              <span className='block'>
                {t('purchaseOrders.cancelRequestNote', {
                  docNo: cancelling.purchaseRequestDocNo ?? cancelling.purchaseRequestId,
                })}
              </span>
            </>
          ) : (
            t(`${def.l}.cancelDescription`)
          )
        }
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
        reasonKind='cancel-order'
        summary={cancelling?.orderNo ?? ''}
        note={
          cancelling?.purchaseRequestId
            ? t('purchaseOrders.cancelRequestNote', {
                docNo: cancelling.purchaseRequestDocNo ?? cancelling.purchaseRequestId,
              })
            : undefined
        }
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
