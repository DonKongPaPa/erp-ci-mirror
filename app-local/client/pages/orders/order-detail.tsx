import { unitName, categoryPathName, useItemDictionaries } from '../items/dictionaries.js';
import { ItemImageThumb } from '../items/item-media.js';
import {
  useApiClient,
  usePageBreadcrumb,
  useToaster,
} from '@nocobase/app-client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import {
  Link,
  Outlet,
  useLocation,
  useParams,
  useResolvedPath,
} from 'react-router';

import { ActionGlyph } from '#components/action-glyph';
import { ConfirmDialog } from '#components/erp/confirm';
import { VoidReasonDialog } from '#components/erp/void-reason-dialog';
import {
  DocumentHeaderFields,
  DocumentPage,
  DocumentSection,
  DocumentStatusBar,
  LinesTable,
} from '#components/erp/document';
import type { DetailField } from '#components/erp/detail';
import { DocFilesPanel } from '#components/erp/doc-files-panel';
import { LegacyDocLinks, LegacySourceBadge } from '#components/erp/legacy-docs';
import { OperationLogPanel } from '#components/erp/operation-log-panel';
import { errorText } from '#components/erp/messages';
import { PendingButton } from '#components/pending-button';
import { Button } from '#components/ui/button';
import { TableCell } from '#components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '#components/ui/tabs';
import { useCanAll } from '#hooks/use-can-all';

import { useAncestorSearch } from '../../routing/route-context.js';
import { PURCHASE_REQUESTS_RESOURCE } from '../purchase-requests/page-id.js';
import {
  PURCHASE_LEDGER_TABS,
  usePurchaseReceiptDocs,
  type PurchaseLedgerTab,
} from '../purchase-orders/ledger-model.js';
import { PurchaseOrderLedgerPanel } from '../purchase-orders/ledger.js';
import {
  SALES_LEDGER_TABS,
  type SalesLedgerTab,
} from '../sales-orders/ledger-model.js';
import { SalesOrderLedgerPanel } from '../sales-orders/ledger.js';
import { OrdersClient, type Order, type OrderLine, type PurchaseOption } from './client.js';
import { PurchaseFromSalesDialog } from './purchase-from-sales-picker.js';
import { OrderReviewPanel } from './order-review-panel.js';
import { SalesTodoPanel } from './sales-todo-panel.js';
import { useReviewAccess } from './review-access.js';
import { useOrder } from './record.js';
import { Dash, ItemCell, OrderStatusBadge } from './fields.js';
import { ORDER_LIST_KEYS, SALES, type OrderKindDef } from './kinds.js';
import { formatAmount, formatDateTime, formatNumber } from './model.js';
import {
  useReferencePage,
  type Item,
  type WarehouseOption,
} from './reference.js';

/** 数量、税率：只管千分位，最多四位小数，不带货币符号。 */
function number(value: number | null | undefined, locale: string): ReactNode {
  return value === undefined || value === null ? (
    <Dash />
  ) : (
    <span className='tabular-nums'>{formatNumber(value, locale)}</span>
  );
}

/** 单价也是钱：同金额一样带货币符号。 */
function unitPrice(value: number | null | undefined, locale: string): ReactNode {
  return value === undefined || value === null ? (
    <Dash />
  ) : (
    <span className='tabular-nums'>{formatAmount(value, locale)}</span>
  );
}

function money(value: number | null | undefined, locale: string): ReactNode {
  return value === undefined || value === null ? (
    <Dash />
  ) : (
    <span className='tabular-nums'>{formatAmount(value, locale)}</span>
  );
}

interface BreadcrumbLevel {
  readonly label: ReactNode;
  readonly to?: { readonly pathname: string; readonly search: string };
}

/** 详情交给它的子页（编辑）的面包屑：列表那一级带着列表的查询串，记录那一级是单号。 */
export interface OrderOutletContext {
  readonly listLevel: BreadcrumbLevel;
  readonly recordLevel: BreadcrumbLevel;
}

/**
 * 一张订单的子页（《基座ERP前端设计》2.4、3.4、3.5）：盖在列表上，页头是单号、状态徽标和这一刻能做的操作，
 * 下面是状态条、表头（含波 0 加片的表头字段与只读合计）、明细与附件。
 * 价格与金额只在持 `viewPrice` 时画；端点没回的键不拿空值当 0。
 */
export function OrderDetailPage({
  def,
  operationLog,
}: {
  readonly def: OrderKindDef;
  /** R-079：只给本片接入的单据类型传；其余单据这一批不挂页签。 */
  readonly operationLog?: {
    readonly docType: string;
    readonly docId: string;
  };
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const api = useApiClient();
  const toaster = useToaster();
  const location = useLocation();
  const orderId = useParams()[def.param] ?? '';
  const dictionaries = useItemDictionaries(true);
  const client = useMemo(() => new OrdersClient(api, def), [api, def]);
  // 一页 29 个动作检查共用一次授权快照读取：key 与原局部变量同名，下面的用法不变。
  const {
    view,
    priceView,
    update,
    submit,
    cancel,
    make,
    itemsView,
    warehouseView,
    // SIMU-F06（D-077）：来源请购单回链只给持请购单窄读的会话；没有动作的只画
    // 一句不带编号的「请购单」。链接只做导航，目标页面的授权由服务端把守。
    requestView,
    // RS-PUR-023：绑定上游要同时有采购写权限和销售订单窄读权限，按最窄范围。
    salesPurchaseOptions,
    // R-021 条目 11：五个台账页签各自复用调用者已有的读动作，没有动作就没有页签；
    // 本条不扩授权。打印按钮走既有 doc-print，认 docPrintPurchaseReceipt.print。
    stockDocsView,
    invoiceReceiptsView,
    expensesView,
    inspectionOrdersView,
    purchaseReturnsView,
    printPurchase,
    // 下游动作按钮按对应的建单动作显隐。
    returnCreate,
    inspectionCreate,
    fundsCreate,
    invoiceCreate,
    expenseCreate,
    orderCreate,
    // RS-SAL-021：销售侧五个下游动作按各自的建单动作显隐；设计明确第六项「采购」不做。
    // 支出 / 请款复用下面的 expenseCreate / fundsCreate —— 两侧同一资源、同一动作。
    saleInvoiceCreate,
    incomeCreate,
    salesReturnCreate,
    // RS-SAL-022：六个台账页签复用各单据已有的读动作，本条不扩授权。
    saleInvoiceRecordsView,
    incomeRecordsView,
    financeRequestsView,
    salesReturnsView,
  } = useCanAll([
    { key: 'view', resource: def.resource, action: 'view' },
    { key: 'priceView', resource: def.resource, action: 'viewPrice' },
    { key: 'update', resource: def.resource, action: 'update' },
    { key: 'submit', resource: def.resource, action: 'submit' },
    { key: 'cancel', resource: def.resource, action: 'cancel' },
    { key: 'make', resource: def.resource, action: def.makeAction },
    {
      key: 'itemsView',
      resource: { type: 'composite', id: 'items' },
      action: 'view',
    },
    {
      key: 'warehouseView',
      resource: { type: 'composite', id: 'inventory' },
      action: 'warehouseView',
    },
    { key: 'requestView', resource: PURCHASE_REQUESTS_RESOURCE, action: 'view' },
    { key: 'salesPurchaseOptions', resource: SALES.resource, action: 'purchaseOptions' },
    {
      key: 'stockDocsView',
      resource: { type: 'composite', id: 'inventory' },
      action: 'stockView',
    },
    {
      key: 'invoiceReceiptsView',
      resource: { type: 'composite', id: 'invoiceReceipts' },
      action: 'view',
    },
    {
      key: 'expensesView',
      resource: { type: 'composite', id: 'expenses' },
      action: 'view',
    },
    {
      key: 'inspectionOrdersView',
      resource: { type: 'composite', id: 'inspectionOrders' },
      action: 'view',
    },
    {
      key: 'purchaseReturnsView',
      resource: { type: 'composite', id: 'purchaseReturns' },
      action: 'view',
    },
    {
      key: 'printPurchase',
      resource: { type: 'composite', id: 'docPrintPurchaseReceipt' },
      action: 'print',
    },
    {
      key: 'returnCreate',
      resource: { type: 'composite', id: 'purchaseReturns' },
      action: 'create',
    },
    {
      key: 'inspectionCreate',
      resource: { type: 'composite', id: 'inspectionOrders' },
      action: 'create',
    },
    {
      key: 'fundsCreate',
      resource: { type: 'composite', id: 'financeRequests' },
      action: 'create',
    },
    {
      key: 'invoiceCreate',
      resource: { type: 'composite', id: 'invoiceReceipts' },
      action: 'create',
    },
    {
      key: 'expenseCreate',
      resource: { type: 'composite', id: 'expenses' },
      action: 'create',
    },
    { key: 'orderCreate', resource: def.resource, action: 'create' },
    {
      key: 'saleInvoiceCreate',
      resource: { type: 'composite', id: 'saleInvoiceRecords' },
      action: 'create',
    },
    {
      key: 'incomeCreate',
      resource: { type: 'composite', id: 'incomeRecords' },
      action: 'create',
    },
    {
      key: 'salesReturnCreate',
      resource: { type: 'composite', id: 'salesReturns' },
      action: 'create',
    },
    {
      key: 'saleInvoiceRecordsView',
      resource: { type: 'composite', id: 'saleInvoiceRecords' },
      action: 'view',
    },
    {
      key: 'incomeRecordsView',
      resource: { type: 'composite', id: 'incomeRecords' },
      action: 'view',
    },
    {
      key: 'financeRequestsView',
      resource: { type: 'composite', id: 'financeRequests' },
      action: 'view',
    },
    {
      key: 'salesReturnsView',
      resource: { type: 'composite', id: 'salesReturns' },
      action: 'view',
    },
  ]);
  // R-064：评审页签按会话实际持有的动作显隐；采购订单本就没有这张页签。
  const review = useReviewAccess();
  const canBindUpstream =
    def.id === 'purchase' && update.can && salesPurchaseOptions.can;
  const [detailTab, setDetailTab] = useState('info');
  const record = useOrder(def, orderId, view.can);
  // 明细行只有物料 id，名字、规格、单位要拿物料列表来对。
  const items = useReferencePage<Item>('items', itemsView.can);
  const warehouses = useReferencePage<WarehouseOption>(
    'warehouses?status=active',
    warehouseView.can,
  );
  const order = record.data;

  // 条目 11：页签定义 × 会话动作 → 这一列页签；只有采购订单挂台账页签。
  const ledgerAccess: Record<PurchaseLedgerTab, boolean> = {
    receipt: stockDocsView.can,
    invoice: invoiceReceiptsView.can,
    payment: expensesView.can,
    inspection: inspectionOrdersView.can,
    return: purchaseReturnsView.can,
  };
  const ledgerPending =
    stockDocsView.isPending ||
    invoiceReceiptsView.isPending ||
    expensesView.isPending ||
    inspectionOrdersView.isPending ||
    purchaseReturnsView.isPending;
  const visibleLedgerTabs =
    def.id === 'purchase' && !ledgerPending
      ? PURCHASE_LEDGER_TABS.filter((tab) => ledgerAccess[tab.id])
      : [];
  const ledgerTab = visibleLedgerTabs.find((tab) => tab.id === detailTab);

  // R-022 第 5 条：销售侧六个台账页签；显隐与采购侧同口径 —— 按读动作，不按角色名。
  const salesLedgerAccess: Record<SalesLedgerTab, boolean> = {
    outbound: stockDocsView.can,
    invoice: saleInvoiceRecordsView.can,
    income: incomeRecordsView.can,
    requestFunds: financeRequestsView.can,
    expense: expensesView.can,
    return: salesReturnsView.can,
  };
  const salesLedgerPending =
    stockDocsView.isPending ||
    saleInvoiceRecordsView.isPending ||
    incomeRecordsView.isPending ||
    financeRequestsView.isPending ||
    expensesView.isPending ||
    salesReturnsView.isPending;
  const visibleSalesLedgerTabs =
    def.id === 'sales' && !salesLedgerPending
      ? SALES_LEDGER_TABS.filter((tab) => salesLedgerAccess[tab.id])
      : [];
  const salesLedgerTab = visibleSalesLedgerTabs.find((tab) => tab.id === detailTab);
  // 「打印」走既有 doc-print：取本单最新一张未作废的入库单（与入库页签同一端点与筛选）。
  const receiptDocs = usePurchaseReceiptDocs(
    orderId,
    def.id === 'purchase' && printPurchase.can && stockDocsView.can && orderId !== '',
  );
  const printDocNo = receiptDocs.rows[0]?.docNo;

  const owner = useResolvedPath('..').pathname;
  const listLevel = {
    label: t(`navigation.${def.l}`),
    to: {
      pathname: owner,
      search: useAncestorSearch(owner, ORDER_LIST_KEYS),
    },
  };
  const recordLevel = {
    label: order?.orderNo ?? t(`${def.l}.detailTitle`),
  };
  // 读不到、读失败时也留着「采购订单 › 这一张单」这两级（navigation.md）。
  usePageBreadcrumb([listLevel, recordLevel]);

  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [filesBusy, setFilesBusy] = useState(false);
  const [fileError, setFileError] = useState<string>();
  // RS-PUR-023：上游销售订单的绑定与打印状态都只改记录本身，不改订单明细。
  const [pickingUpstream, setPickingUpstream] = useState(false);
  const [upstreamBusy, setUpstreamBusy] = useState(false);
  const [upstreamError, setUpstreamError] = useState<string>();
  const [printing, setPrinting] = useState(false);
  const [printError, setPrintError] = useState<string>();

  /** 详情里的附件改动随整组 fileIds 存草稿；已提交的单据只读。 */
  const changeFiles = async (ids: readonly string[]): Promise<void> => {
    if (!order || order.status !== 'draft' || !update.can) return;
    setFilesBusy(true);
    setFileError(undefined);
    try {
      await client.update(order.id, { fileIds: [...ids] });
      record.reload();
    } catch (next) {
      setFileError(errorText(next, t));
    } finally {
      setFilesBusy(false);
    }
  };

  /** RS-PUR-023：绑定上游销售订单。只有草稿且有写权限才出现入口，失败留在页面上。 */
  const bindUpstream = async (option: PurchaseOption): Promise<void> => {
    if (!order) return;
    setUpstreamBusy(true);
    setUpstreamError(undefined);
    try {
      await client.update(order.id, { upstreamSalesOrderId: option.id });
      setPickingUpstream(false);
      toaster.show({ type: 'success', title: t('purchaseOrders.upstream.link', {
        orderNo: option.orderNo,
      }) });
      record.reload();
    } catch (next) {
      setUpstreamError(errorText(next, t));
    } finally {
      setUpstreamBusy(false);
    }
  };

  /** RS-PUR-023：记录已打印，不触发打印。 */
  const markPrinted = async (): Promise<void> => {
    if (!order) return;
    setPrinting(true);
    setPrintError(undefined);
    try {
      await client.markPrinted(order.id);
      toaster.show({ type: 'success', title: t('purchaseOrders.printStatus.updated') });
      record.reload();
    } catch (next) {
      setPrintError(errorText(next, t));
    } finally {
      setPrinting(false);
    }
  };

  /** 提交（下单 / 确认）与取消订单。草稿取消直接确认、已提交必填原因；错写在框里。 */
  const act = async (action: 'submit' | 'cancel', reason?: string): Promise<void> => {
    if (!order) return;
    setBusy(true);
    setActionError(undefined);
    try {
      if (action === 'cancel') await client.cancel(order.id, reason);
      else await client.submit(order.id);
      toaster.show({
        type: 'success',
        title:
          action === 'submit'
            ? t(`${def.l}.submittedToast`, { name: order.orderNo })
            : t(`${def.l}.cancelledToast`, { name: order.orderNo }),
      });
      setConfirming(false);
    } catch (next) {
      const text = errorText(next, t);
      if (action === 'cancel') setActionError(text);
      else toaster.show({ type: 'error', title: text });
    } finally {
      setBusy(false);
      // 成功或被拒，这一张单都可能不是加载时的样子了：重新读一次。
      record.reload();
    }
  };

  const itemsById = useMemo(
    () => new Map((items.items ?? []).map((item) => [item.id, item] as const)),
    [items.items],
  );
  const columns = useMemo<ColumnDef<OrderLine>[]>(() => {
    // RS-SAL-005：销售明细画只读图片列（复刻清单），采购清单 :134 不含图片列。
    const imageColumn: ColumnDef<OrderLine> = {
      id: 'image',
      header: t('orderDocs.fields.image'),
      cell: ({ row }) => {
        const fileId = itemsById.get(row.original.itemId)?.itemImageFileId;
        return fileId ? (
          <ItemImageThumb
            fileId={fileId}
            name={t('orderDocs.fields.imageInLine', { row: row.index + 1 })}
          />
        ) : null;
      },
    };
    const cols: ColumnDef<OrderLine>[] = [
      {
        id: 'index',
        header: '#',
        cell: ({ row }) => (
          <span className='text-muted-foreground tabular-nums'>
            {row.index + 1}
          </span>
        ),
      },
      {
        id: 'item',
        header: t('orderDocs.fields.item'),
        cell: ({ row }) => (
          <ItemCell item={itemsById.get(row.original.itemId)} />
        ),
      },
      {
        id: 'unit',
        header: t('orderDocs.fields.unit'),
        cell: ({ row }) =>
          unitName(dictionaries.data, itemsById.get(row.original.itemId)?.unitCode ?? '') || <Dash />,
      },
      ...(def.id === 'sales' ? [imageColumn] : []),
      // RS-SAL-005：销售与采购明细都画五列物品属性，读物品档案，不落行快照。
      {
        id: 'brand',
        header: t('orderDocs.fields.brand'),
        cell: ({ row }) =>
          itemsById.get(row.original.itemId)?.brand || <Dash />,
      },
      {
        id: 'manufacturerModel',
        header: t('orderDocs.fields.manufacturerModel'),
        cell: ({ row }) =>
          itemsById.get(row.original.itemId)?.manufacturerModel || <Dash />,
      },
      {
        id: 'englishName',
        header: t('orderDocs.fields.englishName'),
        cell: ({ row }) =>
          itemsById.get(row.original.itemId)?.englishName || <Dash />,
      },
      {
        id: 'category',
        header: t('orderDocs.fields.category'),
        cell: ({ row }) =>
          categoryPathName(
            dictionaries.data,
            itemsById.get(row.original.itemId)?.categoryCode ?? null,
          ) || <Dash />,
      },
      {
        id: 'barcode',
        header: t('orderDocs.fields.barcode'),
        cell: ({ row }) =>
          itemsById.get(row.original.itemId)?.barcode || <Dash />,
      },
      {
        id: 'qty',
        header: t('orderDocs.fields.qty'),
        cell: ({ row }) => number(row.original.qty, locale),
      },
      // RS-SAL-005：三列只记录，不参与数量与金额；老单据没有值时画横线。
      {
        id: 'unitRelation',
        header: t('orderDocs.fields.unitRelation'),
        cell: ({ row }) => row.original.unitRelation || <Dash />,
      },
      {
        id: 'baseQty',
        header: t('orderDocs.fields.baseQty'),
        cell: ({ row }) => number(row.original.baseQty, locale),
      },
      {
        id: 'auxUnit',
        header: t('orderDocs.fields.auxUnit'),
        cell: ({ row }) => row.original.auxUnit || <Dash />,
      },
      {
        id: 'taxRate',
        header: t('orderDocs.fields.taxRate'),
        cell: ({ row }) => number(row.original.taxRate, locale),
      },
      {
        id: 'deliveryDate',
        header: t('orderDocs.fields.deliveryDate'),
        cell: ({ row }) => row.original.deliveryDate ?? <Dash />,
      },
      {
        id: 'done',
        header: t(`${def.l}.actions.done`),
        cell: ({ row }) => number(row.original.doneQty, locale),
      },
      {
        id: 'remaining',
        header: t(`${def.l}.actions.remaining`),
        cell: ({ row }) => number(row.original.remainingQty, locale),
      },
    ];
    // 没有 viewPrice 的会话响应里根本没有这些键：整列不画，不画「—」占位。
    if (priceView.can)
      cols.push(
        {
          id: 'price',
          header: t('orderDocs.fields.price'),
          cell: ({ row }) => unitPrice(row.original.price, locale),
        },
        {
          id: 'taxExcludedPrice',
          header: t('orderDocs.fields.taxExcludedPrice'),
          cell: ({ row }) => unitPrice(row.original.taxExcludedPrice, locale),
        },
        {
          id: 'taxExcludedAmount',
          header: t('orderDocs.fields.taxExcludedAmount'),
          cell: ({ row }) => money(row.original.taxExcludedAmount, locale),
        },
        {
          id: 'taxAmount',
          header: t('orderDocs.fields.taxAmount'),
          cell: ({ row }) => money(row.original.taxAmount, locale),
        },
        {
          id: 'taxIncludedAmount',
          header: t('orderDocs.fields.taxIncludedAmount'),
          cell: ({ row }) => money(row.original.taxIncludedAmount, locale),
        },
      );
    return cols;
  }, [ t, def.l, def.id, itemsById, locale, priceView.can, dictionaries.data ]);

  const statusBar = (
    tone: 'neutral' | 'info' | 'destructive',
    node: ReactNode,
  ): ReactElement => <DocumentStatusBar tone={tone}>{node}</DocumentStatusBar>;
  let status: ReactNode;
  if (!view.isPending && !view.can)
    status = statusBar('destructive', t('erp.errors.denied'));
  else if (!order)
    status = statusBar(
      'destructive',
      record.error !== undefined ? (
        errorText(record.error, t)
      ) : (
        <p role='status'>{t('status.loading')}</p>
      ),
    );
  else
    status = (
      <DocumentStatusBar
        tone={
          order.status === 'ordered' || order.status === 'partial'
            ? 'info'
            : 'neutral'
        }
      >
        <span className='flex min-w-0 flex-col gap-1'>
          <span>{orderStatusText(order, def, t)}</span>
          <LegacySourceBadge
            sourceSystem={order.sourceSystem}
            readonly={order.apiStatus === 'received' || order.apiStatus === 'shipped' || order.apiStatus === 'cancelled'}
          />
          {/* 全部数量都生成过入库单（出库单）还没过账：剩余为 0 而已到货为 0。 */}
          {order.status === 'ordered' &&
          order.lines.length > 0 &&
          order.lines.every((line) => line.remainingQty <= 0) ? (
            <span className='text-muted-foreground'>
              {t(`${def.l}.statusBar.issued`)}
            </span>
          ) : null}
        </span>
      </DocumentStatusBar>
    );

  const base = `${def.path}/${encodeURIComponent(order?.id ?? orderId)}`;
  const search = location.search;
  // 条目 11 下游动作的预填参数：订单 id、供应商；金额只有持 viewPrice 的会话带得上。
  const docId = encodeURIComponent(order?.id ?? orderId);
  const supplierParam = order?.partnerId ? `&supplierId=${encodeURIComponent(order.partnerId)}` : '';
  // 销售侧下游单据按客户预填；partnerId 在两侧共用，客户与供应商各取自己的参数名。
  const customerParam = order?.partnerId ? `&customerId=${encodeURIComponent(order.partnerId)}` : '';
  const payable = order?.payableTotal;
  const amountParam =
    payable === undefined || payable === null
      ? ''
      : `&amount=${encodeURIComponent(String(payable))}`;
  const actions =
    order &&
    (order.status === 'draft' || order.status === 'ordered') &&
    cancel.can ? (
      <Button
        variant='outline'
        disabled={busy}
        onClick={() => setConfirming(true)}
      >
        <ActionGlyph action='cancel' />
        {t('orderDocs.actions.cancelOrder')}
      </Button>
    ) : null;

  const warehouseName = warehouses.items?.find(
    (one) => one.id === order?.warehouseId,
  )?.name;
  const fields: readonly DetailField[] = order
    ? [
        {
          label: t(`${def.l}.partnerLabel`),
          value: order.partner?.name,
        },
        {
          label: t('orderDocs.fields.orderDate'),
          value: order.orderDate,
          fieldKey: 'orderDate',
          fieldType: 'date' as const,
          rawValue: order.orderDate,
        },
        {
          label: t('orderDocs.fields.latestDeliveryDate'),
          value: order.latestDeliveryDate,
        },
        {
          label: t('orderDocs.fields.warehouse'),
          value: warehouseName ?? order.warehouseId,
          fieldKey: 'warehouseId',
          fieldType: 'select' as const,
          rawValue: order.warehouseId,
          fieldOptions:
            warehouses.items?.map((one) => ({
              value: one.id,
              label: one.name,
            })) ?? [],
        },
        {
          label: t('orderDocs.fields.contactName'),
          value: order.contactName,
          fieldKey: 'contactName',
          fieldType: 'text' as const,
          rawValue: order.contactName,
        },
        {
          label: t('orderDocs.fields.contactPhone'),
          value: order.contactPhone,
          fieldKey: 'contactPhone',
          fieldType: 'text' as const,
          rawValue: order.contactPhone,
        },
        {
          label: t(`${def.l}.deliveryAddress`),
          value: order.deliveryAddress,
          wide: true,
          fieldKey: 'deliveryAddress',
          fieldType: 'text' as const,
          rawValue: order.deliveryAddress,
        },
        {
          label: t('orderDocs.fields.settlement'),
          value: order.settlementLabel ?? order.settlementCode,
          fieldKey: 'settlementCode',
          fieldType: 'text' as const,
          rawValue: order.settlementCode,
        },
        {
          label: t('orderDocs.fields.project'),
          value: order.projectLabel ?? order.projectCode,
          fieldKey: 'projectCode',
          fieldType: 'text' as const,
          rawValue: order.projectCode,
        },
        ...(def.id === 'sales'
          ? [
              {
                label: t('orderDocs.fields.customerOrderNo'),
                value: order.customerOrderNo,
                fieldKey: 'customerOrderNo',
                fieldType: 'text' as const,
                rawValue: order.customerOrderNo,
              },
              {
                // RS-SAL-004：字典名缺失时回码本身；空着表示未填。
                label: t('salesOrders.fields.salesParty'),
                value: order.salesParty?.name ?? order.salesPartyCode,
              },
            ]
          : []),
        ...(def.id === 'purchase' && order.purchaseRequestId
          ? [
              {
                label: t('orderDocs.fields.sourcePurchaseRequest'),
                value: requestView.can ? (
                  <Link
                    to={`/purchase-requests/${encodeURIComponent(order.purchaseRequestId)}`}
                  >
                    {t('orderDocs.fields.sourceRequestLink', {
                      docNo:
                        order.purchaseRequestDocNo ?? order.purchaseRequestId,
                    })}
                  </Link>
                ) : (
                  t('orderDocs.fields.sourceRequestPlain')
                ),
              },
            ]
          : []),
        ...(def.id === 'purchase'
          ? [
              {
                label: t('orderDocs.fields.upstreamSalesOrder'),
                value: (
                  <span className='flex flex-wrap items-center gap-2'>
                    {order.upstreamSalesOrderId === null || order.upstreamSalesOrderId === undefined
                      ? t('purchaseOrders.upstream.empty')
                      : (
                        <Link
                          to={`/sales-orders/${encodeURIComponent(order.upstreamSalesOrderId)}`}
                        >
                          {order.upstreamSalesOrderNo ?? order.upstreamSalesOrderId}
                        </Link>
                      )}
                    {canBindUpstream && order.status === 'draft' ? (
                      <Button
                        type='button'
                        variant='outline'
                        size='sm'
                        aria-label={t('purchaseOrders.upstream.pick')}
                        disabled={upstreamBusy}
                        onClick={() => setPickingUpstream(true)}
                      >
                        {t('purchaseOrders.upstream.pick')}
                      </Button>
                    ) : null}
                    {upstreamError ? (
                      <span role='alert' className='text-sm text-destructive'>
                        {upstreamError}
                      </span>
                    ) : null}
                  </span>
                ),
              },
            ]
          : []),
        {
          label: t(`${def.l}.handlerLabel`),
          value: order.handler?.name,
        },
        {
          label: t('orderDocs.fields.submittedAt'),
          value: order.submittedAt
            ? formatDateTime(order.submittedAt, locale)
            : undefined,
        },
        {
          label: t('erp.fields.note'),
          value: order.remark,
          wide: true,
          fieldKey: 'remark',
          fieldType: 'text' as const,
          rawValue: order.remark,
        },
        ...(priceView.can
          ? [
              {
                label: t('orderDocs.fields.totalQty'),
                value: number(order.totalQty, locale),
              },
              {
                label: t('orderDocs.fields.taxIncludedTotal'),
                value: money(order.taxIncludedTotal, locale),
              },
              {
                label: t('orderDocs.fields.taxExcludedTotal'),
                value: money(order.taxExcludedTotal, locale),
              },
              {
                label: t('orderDocs.fields.taxTotal'),
                value: money(order.taxTotal, locale),
              },
              {
                label: t('orderDocs.fields.discountAmount'),
                value: money(order.discountAmount, locale),
                fieldKey: 'discountAmount',
                fieldType: 'number' as const,
                rawValue: order.discountAmount,
              },
              {
                label: t(`${def.l}.payableLabel`),
                value: money(order.payableTotal, locale),
              },
              {
                // R-065 第二片：销售侧回写的是 receivedAmount，采购侧仍是原来的 paidAmount。
                // 这里的回链（purchaseRequestId）只属于采购详情，一点不改。
                label: t(`${def.l}.paidLabel`),
                value: money(def.id === 'sales' ? order.receivedAmount ?? 0 : order.paidAmount, locale),
              },
              {
                label: t(`${def.l}.invoicedLabel`),
                value: money(order.invoicedAmount, locale),
              },
            ]
          : []),
      ]
    : [];

  return (
    <>
      <DocumentPage
        title={recordLevel.label}
        badge={order ? <OrderStatusBadge def={def} order={order} /> : undefined}
        correction={
          order
            ? {
                docType: def.id === 'sales' ? 'salesOrders' : 'purchaseOrders',
                docId: order.id,
                editable: order.status === 'draft',
                fields,
              }
            : undefined
        }
        actions={
          order ? (
            <>
              {actions}
              {order.status === 'draft' && update.can ? (
                <Button
                  variant='outline'
                  nativeButton={false}
                  render={<Link to={{ pathname: `${base}/edit`, search }} />}
                >
                  <ActionGlyph action='edit' />
                  {t('erp.actions.edit')}
                </Button>
              ) : null}
              {order.status === 'draft' && submit.can ? (
                <PendingButton busy={busy} action='submit' onClick={() => void act('submit')}>
                  {t(`${def.l}.actions.submit`)}
                </PendingButton>
              ) : null}
              {(order.status === 'ordered' || order.status === 'partial') &&
              make.can ? (
                <Button
                  nativeButton={false}
                  render={
                    <Link
                      to={{ pathname: `${base}/${def.makeSegment}`, search }}
                    />
                  }
                >
                  {t(`${def.l}.actions.make`)}
                </Button>
              ) : null}
              {/* RS-SAL-021 销售侧五个下游动作：开票 / 收款 / 支出 / 请款 / 退货。
                  照采购侧写法用既有 Button + Link，跳各单据的既有新建页并带订单参数；
                  第六项「采购」按 R-022:622 不实现。 */}
              {def.id === 'sales' && saleInvoiceCreate.can ? (
                <Button
                  variant='outline'
                  nativeButton={false}
                  render={
                    <Link
                      to={`/sale-invoice-records/new?salesOrderId=${docId}${customerParam}`}
                    />
                  }
                >
                  {t('salesOrders.actions.invoice')}
                </Button>
              ) : null}
              {def.id === 'sales' && incomeCreate.can ? (
                <Button
                  variant='outline'
                  nativeButton={false}
                  render={
                    <Link
                      to={`/income-records/new?salesOrderId=${docId}${customerParam}`}
                    />
                  }
                >
                  {t('salesOrders.actions.receive')}
                </Button>
              ) : null}
              {/* 支出：支出行已有 sales_order_id 列，链接带订单与客户进新建页预填。
                  请款：financeRequestDocs 没有来源订单列；挂 salesOrderId 不会落库，
                  所以链接仍不带空参数。要预填需新列，走设计门。 */}
              {def.id === 'sales' && expenseCreate.can ? (
                <Button
                  variant='outline'
                  nativeButton={false}
                  render={
                    <Link
                      to={`/expenses/new?salesOrderId=${docId}${customerParam}`}
                    />
                  }
                >
                  {t('salesOrders.actions.expense')}
                </Button>
              ) : null}
              {def.id === 'sales' && fundsCreate.can ? (
                <Button
                  variant='outline'
                  nativeButton={false}
                  render={<Link to='/finance-requests/new' />}
                >
                  {t('salesOrders.actions.requestFunds')}
                </Button>
              ) : null}
              {def.id === 'sales' && salesReturnCreate.can ? (
                <Button
                  variant='outline'
                  nativeButton={false}
                  render={
                    <Link
                      to={`/sales-returns/new?sourceType=order&sourceId=${docId}`}
                    />
                  }
                >
                  {t('salesOrders.actions.returnDoc')}
                </Button>
              ) : null}
              {def.id === 'purchase' && returnCreate.can ? (
                <Button
                  variant='outline'
                  nativeButton={false}
                  render={
                    <Link
                      to={`/purchase-returns/new?sourceType=order&sourceId=${docId}`}
                    />
                  }
                >
                  {t('purchaseOrders.actions.returnDoc')}
                </Button>
              ) : null}
              {def.id === 'purchase' && inspectionCreate.can ? (
                <Button
                  variant='outline'
                  nativeButton={false}
                  render={<Link to={`/inspections/new?purchaseOrderId=${docId}`} />}
                >
                  {t('purchaseOrders.actions.inspect')}
                </Button>
              ) : null}
              {def.id === 'purchase' && fundsCreate.can ? (
                <Button
                  variant='outline'
                  nativeButton={false}
                  render={
                    <Link
                      to={
                        payable === undefined || payable === null
                          ? '/finance-requests/new'
                          : `/finance-requests/new?amount=${encodeURIComponent(String(payable))}`
                      }
                    />
                  }
                >
                  {t('purchaseOrders.actions.requestFunds')}
                </Button>
              ) : null}
              {def.id === 'purchase' && invoiceCreate.can ? (
                <Button
                  variant='outline'
                  nativeButton={false}
                  render={
                    <Link
                      to={`/invoice-receipts/new?purchaseOrderId=${docId}${supplierParam}${amountParam}`}
                    />
                  }
                >
                  {t('purchaseOrders.actions.invoice')}
                </Button>
              ) : null}
              {def.id === 'purchase' && expenseCreate.can ? (
                <Button
                  variant='outline'
                  nativeButton={false}
                  render={
                    <Link
                      to={`/expenses/new?purchaseOrderId=${docId}${supplierParam}${amountParam}`}
                    />
                  }
                >
                  {t('purchaseOrders.actions.pay')}
                </Button>
              ) : null}
              {def.id === 'purchase' && orderCreate.can ? (
                <Button
                  variant='outline'
                  nativeButton={false}
                  render={<Link to={`${def.path}/new?copyFrom=${docId}`} />}
                >
                  {t('purchaseOrders.actions.copy')}
                </Button>
              ) : null}
              {def.id === 'purchase' &&
              printPurchase.can &&
              stockDocsView.can &&
              printDocNo !== undefined ? (
                <Button
                  variant='outline'
                  nativeButton={false}
                  render={
                    <Link
                      to={`/main/doc-print/purchase-receipt/${encodeURIComponent(printDocNo)}`}
                    />
                  }
                >
                  <ActionGlyph action='print' />
                  {t('docPrint.print')}
                </Button>
              ) : null}
            </>
          ) : undefined
        }
        status={status}
      >
        {order ? (
          <>
            {def.id === 'sales' && !review.pending ? (
              // 九个页签在窄屏横向滚动，不撑破详情容器。
              <div className='flex overflow-x-auto'>
                <Tabs value={detailTab} onValueChange={setDetailTab}>
                  <TabsList variant='line' className='shrink-0'>
                    <TabsTrigger value='info' className='px-3'>
                      {t('orderReviews.infoTab')}
                    </TabsTrigger>
                    {visibleSalesLedgerTabs.map((tab) => (
                      <TabsTrigger
                        key={tab.id}
                        value={tab.id}
                        className='px-3'
                        data-testid={`sales-ledger-tab-${tab.id}`}
                      >
                        {t(`salesOrders.ledger.${tab.id}`)}
                      </TabsTrigger>
                    ))}
                    {review.view ? (
                      <TabsTrigger value='reviews' className='px-3' data-testid='order-review-tab-trigger'>
                        {t('orderReviews.tab')}
                      </TabsTrigger>
                    ) : null}
                    <TabsTrigger value='todo' className='px-3' data-testid='sales-todo-tab-trigger'>
                      {t('salesOrders.todo.tab')}
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>
            ) : null}
            {def.id === 'purchase' && (visibleLedgerTabs.length > 0 || review.view) ? (
              <div className='flex overflow-x-auto'>
                <Tabs value={ledgerTab === undefined && detailTab !== 'todo' ? 'info' : detailTab} onValueChange={setDetailTab}>
                  <TabsList variant='line' className='shrink-0'>
                    <TabsTrigger value='info' className='px-3'>
                      {t('orderReviews.infoTab')}
                    </TabsTrigger>
                    {visibleLedgerTabs.map((tab) => (
                      <TabsTrigger
                        key={tab.id}
                        value={tab.id}
                        className='px-3'
                        data-testid={`purchase-ledger-tab-${tab.id}`}
                      >
                        {t(`purchaseOrders.ledger.${tab.id}`)}
                      </TabsTrigger>
                    ))}
                    {review.view ? (
                      <TabsTrigger value='todo' className='px-3' data-testid='purchase-todo-tab-trigger'>
                        {t('salesOrders.todo.tab')}
                      </TabsTrigger>
                    ) : null}
                  </TabsList>
                </Tabs>
              </div>
            ) : null}
            {def.id === 'sales' && detailTab === 'todo' ? (
              <SalesTodoPanel orderId={order.id} kind='sales' access={review} />
            ) : def.id === 'purchase' && detailTab === 'todo' && review.view ? (
              <SalesTodoPanel orderId={order.id} kind='purchase' access={review} />
            ) : def.id === 'sales' && detailTab === 'reviews' && review.view ? (
              <OrderReviewPanel salesOrderId={order.id} access={review} />
            ) : def.id === 'sales' && salesLedgerTab !== undefined ? (
              <SalesOrderLedgerPanel tab={salesLedgerTab.id} orderId={order.id} />
            ) : def.id === 'purchase' && ledgerTab !== undefined ? (
              <PurchaseOrderLedgerPanel tab={ledgerTab.id} orderId={order.id} />
            ) : (
              <>
            <DocumentSection title={t('orderDocs.form.header')}>
              <DocumentHeaderFields fields={fields} />
            </DocumentSection>
            <DocumentSection title={t('orderDocs.fields.lines')}>
              <LinesTable<OrderLine>
                columns={columns}
                rows={order.lines}
                getRowId={(line) => line.id}
                totals={
                  priceView.can && order.taxIncludedTotal !== undefined ? (
                    <>
                      <TableCell
                        colSpan={columns.length - 1}
                        className='text-right font-medium'
                      >
                        {t(`${def.l}.payableLabel`)}
                      </TableCell>
                      <TableCell className='text-right font-medium'>
                        {money(order.payableTotal, locale)}
                      </TableCell>
                    </>
                  ) : undefined
                }
                emptyMessage={t('orderDocs.form.linesEmpty')}
              />
            </DocumentSection>
            {order.legacyLinks === undefined || order.legacyLinks.length === 0 ? null : (
              <DocumentSection title={t('legacyDocs.links')}>
                <LegacyDocLinks links={order.legacyLinks} />
              </DocumentSection>
            )}
            <DocumentSection title={t('erp.docFiles.title')}>
              <DocFilesPanel
                files={order.files ?? []}
                ids={(order.files ?? []).map((file) => file.id)}
                disabled={filesBusy || !update.can || order.status !== 'draft'}
                onChange={(ids) => void changeFiles(ids)}
              />
              {fileError ? (
                <p role='alert' className='text-sm text-destructive'>
                  {fileError}
                </p>
              ) : null}
            </DocumentSection>
            {def.id === 'purchase' ? (
              <DocumentSection title={t('purchaseOrders.printStatus.label')}>
                <div data-testid='purchase-print-status' className='flex flex-wrap items-center gap-2'>
                  <span className='text-sm'>
                    {t(`purchaseOrders.printStatus.${order.printStatus ?? 'unprinted'}`)}
                  </span>
                  {(order.printStatus ?? 'unprinted') === 'unprinted' && update.can ? (
                    <PendingButton
                      busy={printing}
                      action='print'
                      onClick={() => void markPrinted()}
                    >
                      {t('purchaseOrders.printStatus.markPrinted')}
                    </PendingButton>
                  ) : null}
                  {printError ? (
                    <span role='alert' className='text-sm text-destructive'>
                      {printError}
                    </span>
                  ) : null}
                </div>
              </DocumentSection>
            ) : null}
            {operationLog ? (
              <DocumentSection title={t('operationLog.tab')}>
                <OperationLogPanel
                  docType={operationLog.docType}
                  docId={operationLog.docId}
                />
              </DocumentSection>
            ) : null}
              </>
            )}
          </>
        ) : null}
      </DocumentPage>
      {canBindUpstream && pickingUpstream ? (
        <div data-testid='purchase-upstream-picker'>
          <PurchaseFromSalesDialog
            open={pickingUpstream}
            onOpenChange={setPickingUpstream}
            onPick={(option) => void bindUpstream(option)}
          />
        </div>
      ) : null}
      <ConfirmDialog
        open={confirming && order?.status === 'draft'}
        title={t(`${def.l}.cancelTitle`, { name: order?.orderNo ?? '' })}
        description={t(`${def.l}.cancelDescription`)}
        confirmLabel={t('orderDocs.actions.cancelOrder')}
        error={
          actionError ? <span role='alert'>{actionError}</span> : undefined
        }
        busy={busy}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void act('cancel')}
      />
      <VoidReasonDialog
        open={confirming && order !== undefined && order.status !== 'draft'}
        summary={order?.orderNo ?? ''}
        busy={busy}
        error={
          actionError ? <span role='alert'>{actionError}</span> : undefined
        }
        onCancel={() => setConfirming(false)}
        onConfirm={(reason) => void act('cancel', reason)}
      />
      {/* 编辑的子页与生成出入库单的对话框从这里出来：放在子页旁边，下一层盖住这一层。 */}
      <Outlet
        context={{ listLevel, recordLevel } satisfies OrderOutletContext}
      />
    </>
  );
}

function orderStatusText(
  order: Order,
  def: OrderKindDef,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  const total = order.lines.length;
  switch (order.status) {
    case 'draft':
      return t(`${def.l}.statusBar.draft`);
    case 'ordered':
      return t(`${def.l}.statusBar.ordered`);
    case 'partial': {
      const done = order.lines.filter(
        (line) => line.doneQty >= line.qty,
      ).length;
      return t(`${def.l}.statusBar.partial`, {
        done,
        total,
        remaining: total - done,
      });
    }
    case 'done':
      return t(`${def.l}.statusBar.done`, { total });
    case 'cancelled':
      return t(`${def.l}.statusBar.cancelled`);
    default:
      return order.apiStatus;
  }
}
