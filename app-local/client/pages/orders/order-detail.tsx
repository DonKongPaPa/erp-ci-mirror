import {
  useApiClient,
  usePageBreadcrumb,
  useToaster,
} from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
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
import { errorText, type Translate } from '#components/erp/messages';
import { PendingButton } from '#components/pending-button';
import { Button } from '#components/ui/button';
import { TableCell } from '#components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '#components/ui/tabs';

import { useAncestorSearch } from '../../routing/route-context.js';
import { PURCHASE_REQUESTS_RESOURCE } from '../purchase-requests/page-id.js';
import {
  PURCHASE_LEDGER_TABS,
  usePurchaseReceiptDocs,
  type PurchaseLedgerTab,
} from '../purchase-orders/ledger-model.js';
import { PurchaseOrderLedgerPanel } from '../purchase-orders/ledger.js';
import { OrdersClient, type Order, type OrderLine } from './client.js';
import { OrderReviewPanel } from './order-review-panel.js';
import { useReviewAccess } from './review-access.js';
import { useOrder } from './record.js';
import { Dash, ItemCell, OrderStatusBadge } from './fields.js';
import { ORDER_LIST_KEYS, type OrderKindDef } from './kinds.js';
import { formatAmount, formatDateTime, formatNumber } from './model.js';
import {
  useReferencePage,
  type Item,
  type WarehouseOption,
} from './reference.js';

/** 数量、单价：只管千分位，最多四位小数。 */
function number(value: number | null | undefined, locale: string): ReactNode {
  return value === undefined || value === null ? (
    <Dash />
  ) : (
    <span className='tabular-nums'>{formatNumber(value, locale)}</span>
  );
}

function money(
  value: number | null | undefined,
  locale: string,
  t: Translate,
): ReactNode {
  return value === undefined || value === null ? (
    <Dash />
  ) : (
    <span className='tabular-nums'>
      {t('orderDocs.money', { amount: formatAmount(value, locale) })}
    </span>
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
  const client = useMemo(() => new OrdersClient(api, def), [api, def]);
  const view = useCan({ resource: def.resource, action: 'view' });
  const priceView = useCan({ resource: def.resource, action: 'viewPrice' });
  const update = useCan({ resource: def.resource, action: 'update' });
  const submit = useCan({ resource: def.resource, action: 'submit' });
  const cancel = useCan({ resource: def.resource, action: 'cancel' });
  const make = useCan({ resource: def.resource, action: def.makeAction });
  const itemsView = useCan({
    resource: { type: 'composite', id: 'items' },
    action: 'view',
  });
  const warehouseView = useCan({
    resource: { type: 'composite', id: 'inventory' },
    action: 'warehouseView',
  });
  // SIMU-F06（D-077）：来源请购单回链只给持请购单窄读的会话；没有动作的只画
  // 一句不带编号的「请购单」。链接只做导航，目标页面的授权由服务端把守。
  const requestView = useCan({
    resource: PURCHASE_REQUESTS_RESOURCE,
    action: 'view',
  });
  // R-064：评审页签按会话实际持有的动作显隐；采购订单本就没有这张页签。
  const review = useReviewAccess();
  // R-021 条目 11：五个台账页签各自复用调用者已有的读动作，没有动作就没有页签；
  // 本条不扩授权。打印按钮走既有 doc-print，认 docPrintPurchaseReceipt.print。
  const stockDocsView = useCan({
    resource: { type: 'composite', id: 'inventory' },
    action: 'stockView',
  });
  const invoiceReceiptsView = useCan({
    resource: { type: 'composite', id: 'invoiceReceipts' },
    action: 'view',
  });
  const expensesView = useCan({
    resource: { type: 'composite', id: 'expenses' },
    action: 'view',
  });
  const inspectionOrdersView = useCan({
    resource: { type: 'composite', id: 'inspectionOrders' },
    action: 'view',
  });
  const purchaseReturnsView = useCan({
    resource: { type: 'composite', id: 'purchaseReturns' },
    action: 'view',
  });
  const printPurchase = useCan({
    resource: { type: 'composite', id: 'docPrintPurchaseReceipt' },
    action: 'print',
  });
  // 下游动作按钮按对应的建单动作显隐。
  const returnCreate = useCan({
    resource: { type: 'composite', id: 'purchaseReturns' },
    action: 'create',
  });
  const inspectionCreate = useCan({
    resource: { type: 'composite', id: 'inspectionOrders' },
    action: 'create',
  });
  const fundsCreate = useCan({
    resource: { type: 'composite', id: 'financeRequests' },
    action: 'create',
  });
  const invoiceCreate = useCan({
    resource: { type: 'composite', id: 'invoiceReceipts' },
    action: 'create',
  });
  const expenseCreate = useCan({
    resource: { type: 'composite', id: 'expenses' },
    action: 'create',
  });
  const orderCreate = useCan({ resource: def.resource, action: 'create' });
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
          itemsById.get(row.original.itemId)?.unitCode ?? <Dash />,
      },
      {
        id: 'qty',
        header: t('orderDocs.fields.qty'),
        cell: ({ row }) => number(row.original.qty, locale),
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
          cell: ({ row }) => number(row.original.price, locale),
        },
        {
          id: 'taxExcludedPrice',
          header: t('orderDocs.fields.taxExcludedPrice'),
          cell: ({ row }) => number(row.original.taxExcludedPrice, locale),
        },
        {
          id: 'taxExcludedAmount',
          header: t('orderDocs.fields.taxExcludedAmount'),
          cell: ({ row }) => money(row.original.taxExcludedAmount, locale, t),
        },
        {
          id: 'taxAmount',
          header: t('orderDocs.fields.taxAmount'),
          cell: ({ row }) => money(row.original.taxAmount, locale, t),
        },
        {
          id: 'taxIncludedAmount',
          header: t('orderDocs.fields.taxIncludedAmount'),
          cell: ({ row }) => money(row.original.taxIncludedAmount, locale, t),
        },
      );
    return cols;
  }, [t, def.l, itemsById, locale, priceView.can]);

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
  const fields: (DetailField | false)[] = order
    ? [
        {
          label: t(`${def.l}.partnerLabel`),
          value: order.partner?.name,
        },
        { label: t('orderDocs.fields.orderDate'), value: order.orderDate },
        {
          label: t('orderDocs.fields.latestDeliveryDate'),
          value: order.latestDeliveryDate,
        },
        {
          label: t('orderDocs.fields.warehouse'),
          value: warehouseName ?? order.warehouseId,
        },
        {
          label: t('orderDocs.fields.contactName'),
          value: order.contactName,
        },
        {
          label: t('orderDocs.fields.contactPhone'),
          value: order.contactPhone,
        },
        {
          label: t(`${def.l}.deliveryAddress`),
          value: order.deliveryAddress,
          wide: true,
        },
        {
          label: t('orderDocs.fields.settlement'),
          value: order.settlementLabel ?? order.settlementCode,
        },
        {
          label: t('orderDocs.fields.project'),
          value: order.projectLabel ?? order.projectCode,
        },
        ...(def.id === 'sales'
          ? [
              {
                label: t('orderDocs.fields.customerOrderNo'),
                value: order.customerOrderNo,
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
        { label: t('erp.fields.note'), value: order.remark, wide: true },
        ...(priceView.can
          ? [
              {
                label: t('orderDocs.fields.totalQty'),
                value: number(order.totalQty, locale),
              },
              {
                label: t('orderDocs.fields.taxIncludedTotal'),
                value: money(order.taxIncludedTotal, locale, t),
              },
              {
                label: t('orderDocs.fields.taxExcludedTotal'),
                value: money(order.taxExcludedTotal, locale, t),
              },
              {
                label: t('orderDocs.fields.taxTotal'),
                value: money(order.taxTotal, locale, t),
              },
              {
                label: t('orderDocs.fields.discountAmount'),
                value: money(order.discountAmount, locale, t),
              },
              {
                label: t(`${def.l}.payableLabel`),
                value: money(order.payableTotal, locale, t),
              },
              {
                // R-065 第二片：销售侧回写的是 receivedAmount，采购侧仍是原来的 paidAmount。
                // 这里的回链（purchaseRequestId）只属于采购详情，一点不改。
                label: t(`${def.l}.paidLabel`),
                value: money(def.id === 'sales' ? order.receivedAmount ?? 0 : order.paidAmount, locale, t),
              },
              {
                label: t(`${def.l}.invoicedLabel`),
                value: money(order.invoicedAmount, locale, t),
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
            {def.id === 'sales' && review.view && !review.pending ? (
              <Tabs value={detailTab} onValueChange={setDetailTab}>
                <TabsList variant='line'>
                  <TabsTrigger value='info' className='px-3'>
                    {t('orderReviews.infoTab')}
                  </TabsTrigger>
                  <TabsTrigger value='reviews' className='px-3' data-testid='order-review-tab-trigger'>
                    {t('orderReviews.tab')}
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            ) : null}
            {def.id === 'purchase' && visibleLedgerTabs.length > 0 ? (
              <Tabs value={ledgerTab === undefined ? 'info' : detailTab} onValueChange={setDetailTab}>
                <TabsList variant='line'>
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
                </TabsList>
              </Tabs>
            ) : null}
            {def.id === 'sales' && detailTab === 'reviews' && review.view ? (
              <OrderReviewPanel salesOrderId={order.id} access={review} />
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
                        {money(order.payableTotal, locale, t)}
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
