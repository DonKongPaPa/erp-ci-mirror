import { useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import {
  Link,
  Outlet,
  useLocation,
  useParams,
  useSearchParams,
} from 'react-router';

import {
  ActiveBadge,
  DetailFields,
  DetailSection,
  RecordDrawer,
  TypeBadge,
} from '#components/erp/detail';
import { RecordRoute } from '#components/erp/form-route';
import { errorText } from '#components/erp/messages';
import { useRecord } from '#components/erp/record';
import { StatusBadge } from '#components/status-badge';
import { Button } from '#components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '#components/ui/tabs';

import { dayText } from '#lib/format';
import { PROCESS_DOC_RESOURCE } from '#lib/process-documents';

import { PURCHASE_ORDERS_RESOURCE } from '../purchase-orders/page-id.js';
import { SALES_ORDERS_RESOURCE } from '../sales-orders/page-id.js';
import { INVENTORY_RESOURCE } from '../warehouses/page-id.js';

import {
  ItemsClient,
  type Item,
  type ItemBomRelation,
  type ItemRelationOrder,
  type ItemRelations,
  type ItemStockTransaction,
} from './client.js';
import {
  categoryLabel,
  unitLabel,
  useItemDictionaries,
} from './dictionaries.js';
import { LabelPrintDialog } from './label-print-dialog.js';
import { itemTypeLabel } from './model.js';
import { ITEMS_RESOURCE } from './page-id.js';
import { ProcessDocumentsPanel } from './process-documents-panel.js';
import { useStatusChange } from './status-change.js';

/**
 * 物料的详情抽屉（`/items/:itemId`）：最上面是名称、类型与状态徽标，正文是「标签 — 值」，
 * 页脚是这条物料的停用（启用）与编辑。编辑是在抽屉上再叠一个对话框。
 */
export default function ItemDetailPage(): ReactElement {
  const { itemId = '' } = useParams();
  const { t } = useTranslation();
  const api = useApiClient();
  const client = useMemo(() => new ItemsClient(api), [api]);
  const view = useCan({ resource: ITEMS_RESOURCE, action: 'view' });
  const manage = useCan({ resource: ITEMS_RESOURCE, action: 'manage' });
  const purchasePrice = useCan({
    resource: ITEMS_RESOURCE,
    action: 'viewPurchasePrice',
  });
  const salesPrice = useCan({
    resource: ITEMS_RESOURCE,
    action: 'viewSalesPrice',
  });
  const processDocMaintain = useCan({
    resource: PROCESS_DOC_RESOURCE,
    action: 'maintain',
  });
  // RS-ITM-015：开单入口按下游单据自己的建单动作显隐，不借 items.manage 放大授权。
  const purchaseCreate = useCan({
    resource: PURCHASE_ORDERS_RESOURCE,
    action: 'create',
  });
  const salesCreate = useCan({
    resource: SALES_ORDERS_RESOURCE,
    action: 'create',
  });
  const stockWrite = useCan({
    resource: INVENTORY_RESOURCE,
    action: 'stockWrite',
  });
  const pending =
    view.isPending ||
    manage.isPending ||
    purchasePrice.isPending ||
    salesPrice.isPending ||
    processDocMaintain.isPending ||
    purchaseCreate.isPending ||
    salesCreate.isPending ||
    stockWrite.isPending;
  const record = useRecord<Item>(
    `items/${encodeURIComponent(itemId)}`,
    view.can,
  );
  const dictionaries = useItemDictionaries(view.can, pending);
  return (
    <>
      {/* 编辑的路由对话框叠在抽屉上，从这个出口出来；直接敲它的地址时抽屉还在读，也要先有这个出口。 */}
      <Outlet />
      <RecordRoute title={t('items.detailTitle')} record={record} drawer>
        {(item) => (
          <ItemDrawer
            item={item}
            client={client}
            reload={record.reload}
            canManage={manage.can}
            canViewPurchasePrice={purchasePrice.can}
            canViewSalesPrice={salesPrice.can}
            canMaintainProcessDocs={processDocMaintain.can}
            canPurchaseCreate={purchaseCreate.can}
            canSalesCreate={salesCreate.can}
            canStockWrite={stockWrite.can}
            // 字典只是把编码换成名字：还没读到或读不到时照常显示这一条，编码照写。
            unit={
              dictionaries.data
                ? unitLabel(dictionaries.data, item.unitCode, t)
                : item.unitCode
            }
            category={
              dictionaries.data
                ? categoryLabel(dictionaries.data, item.categoryCode, t)
                : item.categoryCode
            }
          />
        )}
      </RecordRoute>
    </>
  );
}

function ItemDrawer({
  item,
  client,
  reload,
  canManage,
  canViewPurchasePrice,
  canViewSalesPrice,
  canMaintainProcessDocs,
  canPurchaseCreate,
  canSalesCreate,
  canStockWrite,
  unit,
  category,
}: {
  readonly item: Item;
  readonly client: ItemsClient;
  readonly reload: () => void;
  readonly canManage: boolean;
  readonly canViewPurchasePrice: boolean;
  readonly canViewSalesPrice: boolean;
  readonly canMaintainProcessDocs: boolean;
  readonly canPurchaseCreate: boolean;
  readonly canSalesCreate: boolean;
  readonly canStockWrite: boolean;
  readonly unit: string;
  readonly category: string | null;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const TAB_KEYS = ['info', 'relations', 'stock', 'boms', 'print', 'processDocs', 'supplierQuotations'] as const;
  type ItemTab = (typeof TAB_KEYS)[number];
  const rawTab = params.get('tab') ?? '';
  const tab: ItemTab = (TAB_KEYS as readonly string[]).includes(rawTab)
    ? (rawTab as ItemTab)
    : 'info';
  // 四段往来各看各的动作；缺权只影响那一段，不挡 items.view 的详情主流程。
  const canPurchases = useCan({
    resource: { type: 'composite', id: 'purchaseOrders' },
    action: 'view',
  });
  const canSales = useCan({
    resource: { type: 'composite', id: 'salesOrders' },
    action: 'view',
  });
  // 金额是订单的独立只读动作：有订单读、没有 viewPrice 时不画金额列。
  const canPurchasesPrice = useCan({
    resource: { type: 'composite', id: 'purchaseOrders' },
    action: 'viewPrice',
  });
  const canSalesPrice = useCan({
    resource: { type: 'composite', id: 'salesOrders' },
    action: 'viewPrice',
  });
  const canStock = useCan({
    resource: { type: 'composite', id: 'inventory' },
    action: 'stockView',
  });
  const canBoms = useCan({
    resource: { type: 'composite', id: 'boms' },
    action: 'view',
  });
  const permissionsPending =
    canPurchases.isPending || canSales.isPending ||
    canPurchasesPrice.isPending || canSalesPrice.isPending ||
    canStock.isPending || canBoms.isPending;
  const [relations, setRelations] = useState<ItemRelations>();
  const [relationsError, setRelationsError] = useState<string>();
  const needsRelations =
    tab === 'relations'
      ? canPurchases.can || canSales.can
      : tab === 'stock'
        ? canStock.can
        : tab === 'boms'
          ? canBoms.can
          : false;
  useEffect(() => {
    // 没有那一段的授权就不发请求：页签直接显示「无权查看」，不用整体请求再丢掉。
    if (!needsRelations || permissionsPending || relations !== undefined) return;
    let live = true;
    void client.relations(item.id).then(
      (data) => {
        if (live) setRelations(data);
      },
      (cause: unknown) => {
        if (live) setRelationsError(errorText(cause, t));
      },
    );
    return () => {
      live = false;
    };
  }, [needsRelations, permissionsPending, relations, client, item.id, t]);
  const base = `/items/${encodeURIComponent(item.id)}`;
  const active = item.status === 'active';
  const { dialog, ask, activate } = useStatusChange<Item>({
    change: (_, status) => client.update(item.id, { status }),
    nameOf: (record) => record.name,
    noun: t('items.noun.item'),
    description: t('items.deactivateDescription'),
    reload,
  });
  return (
    <RecordDrawer
      title={item.name}
      badges={
        <>
          <TypeBadge>{itemTypeLabel(item.itemType, t)}</TypeBadge>
          <ActiveBadge active={active} />
          {/* R019-06：隐藏是可见性状态，与停用并列显示。 */}
          {item.hidden ? (
            <StatusBadge size='sm' tone='warning'>
              {t('items.status.hidden')}
            </StatusBadge>
          ) : null}
        </>
      }
      description={t('items.codeLabel', { code: item.code })}
      footer={
        canManage ? (
          <>
            <Button
              variant='outline'
              onClick={() => (active ? ask(item) : activate(item))}
            >
              {active ? t('erp.actions.deactivate') : t('erp.actions.activate')}
            </Button>
            {/* 已停用的物料要先启用才能改：那一会儿不画编辑。 */}
            {active ? (
              <Button
                nativeButton={false}
                render={<Link to={`${base}/edit${location.search}`} />}
              >
                {t('erp.actions.edit')}
              </Button>
            ) : null}
          </>
        ) : undefined
      }
    >
      <Tabs
        value={tab}
        onValueChange={(next) =>
          setParams(
            (old) => {
              const updated = new URLSearchParams(old);
              updated.set('tab', String(next));
              return updated;
            },
            { replace: true },
          )
        }
      >
        <TabsList variant='line'>
          <TabsTrigger value='info' className='px-3'>
            {t('erp.detail.basic')}
          </TabsTrigger>
          <TabsTrigger value='relations' className='px-3'>
            {t('items.tabs.relations')}
          </TabsTrigger>
          <TabsTrigger value='stock' className='px-3'>
            {t('items.tabs.stockTransactions')}
          </TabsTrigger>
          <TabsTrigger value='boms' className='px-3'>
            {t('items.tabs.boms')}
          </TabsTrigger>
          <TabsTrigger value='print' className='px-3'>
            {t('items.tabs.printLabel')}
          </TabsTrigger>
          <TabsTrigger value='processDocs' className='px-3'>
            {t('processDocs.tab')}
          </TabsTrigger>
          <TabsTrigger value='supplierQuotations' className='px-3'>
            {t('items.tabs.supplierQuotations')}
          </TabsTrigger>
        </TabsList>
      </Tabs>
      {tab === 'info' ? (
        <>
        <DetailSection title={t('erp.detail.basic')}>
          <DetailFields
          fields={[
            { label: t('erp.fields.name'), value: item.name },
            { label: t('erp.fields.code'), value: item.code },
            {
              label: t('erp.fields.type'),
              value: itemTypeLabel(item.itemType, t),
            },
            {
              label: t('erp.fields.status'),
              value: active ? t('erp.status.active') : t('erp.status.inactive'),
            },
            { label: t('items.columns.spec'), value: item.spec },
            { label: t('items.columns.category'), value: category },
            { label: t('items.columns.unit'), value: unit },
            { label: t('items.columns.legacyCode'), value: item.legacyCode },
            { label: t('items.columns.englishName'), value: item.englishName },
            { label: t('items.columns.stockMin'), value: item.stockMin },
            { label: t('items.columns.stockMax'), value: item.stockMax },
            // RS-ITM-013：总库存就是库存余额汇总（服务端 currentStock）；没有库存读动作时
            // 服务端不回这个键，这一行也不画，不拿 0 冒充余额。
            ...(canStock.can
              ? [
                  {
                    label: t('items.columns.currentStock'),
                    value: item.currentStock,
                  },
                ]
              : []),
            ...(canViewPurchasePrice
              ? [
                  {
                    label: t('items.columns.basePurchasePrice'),
                    value:
                      item.basePurchasePrice === null ||
                      item.basePurchasePrice === undefined
                        ? null
                        : moneyText(locale, item.basePurchasePrice),
                  },
                ]
              : []),
            ...(canViewSalesPrice
              ? [
                  {
                    label: t('items.columns.baseSalesPrice'),
                    value:
                      item.baseSalesPrice === null ||
                      item.baseSalesPrice === undefined
                        ? null
                        : moneyText(locale, item.baseSalesPrice),
                  },
                ]
              : []),
            { label: t('items.columns.barcode'), value: item.barcode },
            { label: t('items.columns.brand'), value: item.brand },
            {
              label: t('items.columns.manufacturerModel'),
              value: item.manufacturerModel,
            },
            { label: t('items.columns.auxUnit'), value: item.auxUnitCode },
            { label: t('items.columns.unitRatio'), value: item.unitRatio },
            {
              label: t('items.columns.purchaseLeadDays'),
              value: item.purchaseLeadDays,
            },
            { label: t('erp.fields.note'), value: item.note, wide: true },
          ]}
        />
        </DetailSection>
        <DetailSection title={t('items.orderActions.title')}>
          <p className='text-sm text-muted-foreground'>
            {t('items.orderActions.description')}
          </p>
          <div className='flex flex-wrap gap-2'>
            {canPurchaseCreate ? (
              <Button
                nativeButton={false}
                render={
                  <Link
                    to={`/purchase-orders/new?itemId=${encodeURIComponent(item.id)}`}
                  />
                }
              >
                {t('items.orderActions.purchase')}
              </Button>
            ) : null}
            {canSalesCreate ? (
              <Button
                nativeButton={false}
                render={
                  <Link
                    to={`/sales-orders/new?itemId=${encodeURIComponent(item.id)}`}
                  />
                }
              >
                {t('items.orderActions.sales')}
              </Button>
            ) : null}
            {canStockWrite ? (
              <>
                <Button
                  nativeButton={false}
                  render={
                    <Link
                      to={`/inbound-orders/new?itemId=${encodeURIComponent(item.id)}`}
                    />
                  }
                >
                  {t('items.orderActions.inbound')}
                </Button>
                <Button
                  nativeButton={false}
                  render={
                    <Link
                      to={`/outbound-orders/new?itemId=${encodeURIComponent(item.id)}`}
                    />
                  }
                >
                  {t('items.orderActions.outbound')}
                </Button>
              </>
            ) : null}
          </div>
        </DetailSection>
        </>
      ) : tab === 'supplierQuotations' ? (
        <SupplierQuotationsTab />
      ) : tab === 'processDocs' ? (
        <ProcessDocumentsPanel
          itemId={item.id}
          canMaintain={canMaintainProcessDocs}
        />
      ) : tab === 'print' ? (
        <PrintLabelTab item={item} />
      ) : (
        <RelationsTab
          tab={tab}
          canPurchases={canPurchases.can}
          canSales={canSales.can}
          showPurchaseAmount={canPurchasesPrice.can}
          showSalesAmount={canSalesPrice.can}
          canStock={canStock.can}
          canBoms={canBoms.can}
          relations={relations}
          error={relationsError}
        />
      )}
      {dialog}
    </RecordDrawer>
  );
}

function numberText(locale: string, value: number): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(value);
}

function moneyText(locale: string, value: number): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'CNY',
    minimumFractionDigits: 2,
  }).format(value);
}

function NoPermission(): ReactElement {
  const { t } = useTranslation();
  return (
    <p role='status' className='text-sm text-muted-foreground'>
      {t('items.relations.noPermission')}
    </p>
  );
}

function Loading(): ReactElement {
  const { t } = useTranslation();
  return <p role='status'>{t('status.loading')}</p>;
}

function OrderList({
  rows,
  locale,
  showAmount,
}: {
  readonly rows: readonly ItemRelationOrder[];
  readonly locale: string;
  readonly showAmount: boolean;
}): ReactElement {
  const { t } = useTranslation();
  if (rows.length === 0) {
    return <p className='text-sm text-muted-foreground'>{t('items.relations.empty')}</p>;
  }
  return (
    <ul className='flex flex-col divide-y divide-border'>
      {rows.map((row) => (
        <li
          key={`${row.orderNo}-${row.orderDate}-${row.qty}-${row.amount ?? 'null'}`}
          className={`grid gap-1 py-2 text-sm ${showAmount ? 'sm:grid-cols-4' : 'sm:grid-cols-3'}`}
        >
          <span className='font-medium tabular-nums'>{row.orderNo}</span>
          <span>{row.orderDate}</span>
          <span className='tabular-nums'>{numberText(locale, row.qty)}</span>
          {showAmount ? (
            <span className='tabular-nums'>
              {row.amount === null
                ? t('items.relations.none')
                : moneyText(locale, row.amount)}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function StockList({
  rows,
  locale,
}: {
  readonly rows: readonly ItemStockTransaction[];
  readonly locale: string;
}): ReactElement {
  const { t } = useTranslation();
  if (rows.length === 0) {
    return <p className='text-sm text-muted-foreground'>{t('items.stockTransactions.empty')}</p>;
  }
  return (
    <ul className='flex flex-col divide-y divide-border'>
      {rows.map((row) => (
        <li
          key={`${row.docNo}-${row.at}-${row.qtyDelta}-${row.balanceAfter}`}
          className='grid gap-1 py-2 text-sm sm:grid-cols-4'
        >
          <span className='font-medium tabular-nums'>{row.docNo}</span>
          <span>{dayText(row.at) || '—'}</span>
          <span className='tabular-nums'>{numberText(locale, row.qtyDelta)}</span>
          <span className='tabular-nums'>{numberText(locale, row.balanceAfter)}</span>
        </li>
      ))}
    </ul>
  );
}

function BomList({
  rows,
  locale,
}: {
  readonly rows: readonly ItemBomRelation[];
  readonly locale: string;
}): ReactElement {
  const { t } = useTranslation();
  if (rows.length === 0) {
    return <p className='text-sm text-muted-foreground'>{t('items.boms.empty')}</p>;
  }
  return (
    <ul className='flex flex-col divide-y divide-border'>
      {rows.map((row) => (
        <li
          key={row.docNo}
          className='grid gap-1 py-2 text-sm sm:grid-cols-4'
        >
          <span className='font-medium tabular-nums'>{row.docNo}</span>
          <span>{row.version}</span>
          <span>{row.isDefault ? t('items.boms.yes') : t('items.boms.no')}</span>
          <span className='tabular-nums'>
            {row.dailyOutput === null
              ? t('items.boms.none')
              : numberText(locale, row.dailyOutput)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function RelationsTab({
  tab,
  canPurchases,
  canSales,
  showPurchaseAmount,
  showSalesAmount,
  canStock,
  canBoms,
  relations,
  error,
}: {
  readonly tab: 'relations' | 'stock' | 'boms';
  readonly canPurchases: boolean;
  readonly canSales: boolean;
  readonly showPurchaseAmount: boolean;
  readonly showSalesAmount: boolean;
  readonly canStock: boolean;
  readonly canBoms: boolean;
  readonly relations?: ItemRelations;
  readonly error?: string;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  if (error !== undefined) {
    return (
      <p role='alert' className='text-sm text-destructive'>
        {error}
      </p>
    );
  }
  if (tab === 'relations') {
    return (
      <>
        <DetailSection title={t('items.relations.purchases')}>
          {canPurchases
            ? relations
              ? (
                  <OrderList
                    rows={relations.purchases}
                    locale={locale}
                    showAmount={showPurchaseAmount}
                  />
                )
              : <Loading />
            : <NoPermission />}
        </DetailSection>
        <DetailSection title={t('items.relations.sales')}>
          {canSales
            ? relations
              ? (
                  <OrderList
                    rows={relations.sales}
                    locale={locale}
                    showAmount={showSalesAmount}
                  />
                )
              : <Loading />
            : <NoPermission />}
        </DetailSection>
      </>
    );
  }
  if (tab === 'stock') {
    return (
      <DetailSection title={t('items.tabs.stockTransactions')}>
        {canStock
          ? relations
            ? <StockList rows={relations.stockTransactions} locale={locale} />
            : <Loading />
          : <NoPermission />}
      </DetailSection>
    );
  }
  return (
    <DetailSection title={t('items.tabs.boms')}>
      {canBoms
        ? relations
          ? <BomList rows={relations.boms} locale={locale} />
          : <Loading />
        : <NoPermission />}
    </DetailSection>
  );
}

/** 供应商报价由采购流水线做：物品详情这里只留空态说明与入口，不拉数据。 */
function SupplierQuotationsTab(): ReactElement {
  const { t } = useTranslation();
  return (
    <DetailSection title={t('items.tabs.supplierQuotations')}>
      <p role='status' className='text-sm text-muted-foreground'>
        {t('items.supplierQuotations.placeholder')}
      </p>
      <Button
        nativeButton={false}
        render={<Link to='/supplier-quotations' />}
      >
        {t('items.supplierQuotations.viewList')}
      </Button>
    </DetailSection>
  );
}

/** R019-07：打开打印弹窗；模板、份数与数量都在弹窗里选。 */
function PrintLabelTab({ item }: { readonly item: Item }): ReactElement {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <DetailSection title={t('items.tabs.printLabel')}>
      <p className='text-sm text-muted-foreground'>{t('items.printLabel.intro')}</p>
      <Button type='button' variant='outline' onClick={() => setOpen(true)}>
        {t('items.printLabel.button')}
      </Button>
      <LabelPrintDialog item={item} open={open} onOpenChange={setOpen} />
    </DetailSection>
  );
}
