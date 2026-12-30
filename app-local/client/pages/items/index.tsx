import { useTranslation } from '@nocobase/i18n/client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useMemo, type ReactElement } from 'react';
import { Outlet, useLocation, useSearchParams } from 'react-router';

import { ListImportExport } from '#components/erp/list-import-export';
import type { ExportColumn } from '#components/erp/list-import-export-csv';
import {
  ListPage,
  ListTabs,
  NewButton,
  type ListTab,
} from '#components/erp/list-page';
import { useEntityList } from '#components/erp/list-state';

import type { Item } from './client.js';
import { CategoryList } from './category-list.js';
import { ItemList } from './item-list.js';
import { ITEMS_RESOURCE, type ListAccess } from './page-id.js';
import { UnitList } from './unit-list.js';

const VIEWS = ['list', 'units', 'categories'] as const;
type ItemView = (typeof VIEWS)[number];

/** 展开的筛选都记在地址栏上（与列表表同源）。 */
const ITEM_FILTER_KEYS = [
  'itemType',
  'categoryCode',
  'stockStatus',
  'displayStatus',
  'hidden',
] as const;

/** 换标签就是换一组数据：搜索、页码、「含已停用」和物料清单的两个筛选都清掉，只留标签。 */
const TAB_RESET_KEYS = [
  'q',
  'page',
  'pageSize',
  'includeInactive',
  'itemType',
  'categoryCode',
  'hidden',
] as const;

/**
 * 物料（`/items`，R-019）：物料清单、计量单位、物料分类三个标签，当前标签记在地址栏的 `view` 上；
 * 换标签时页头的主按钮也跟着换。读要 items.view；物料清单的「新建」给 items.create 或
 * items.manage，其余写（单位与分类的新建、编辑等）仍只要 items.manage。
 */
export default function ItemsPage(): ReactElement {
  const { t } = useTranslation();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const view = useCan({ resource: ITEMS_RESOURCE, action: 'view' });
  const create = useCan({ resource: ITEMS_RESOURCE, action: 'create' });
  const manage = useCan({ resource: ITEMS_RESOURCE, action: 'manage' });
  // 导入页只在系统设置露出，授权按页面判定；没有页面权限的人看不到这个入口。
  const importAccess = useCan({
    resource: { type: 'page', id: 'imports' }, action: 'access',
  });
  // 导出列跟着列表的同一组窄读判定走，没有这些动作的人列表里也没有对应的列。
  const purchasePrice = useCan({
    resource: ITEMS_RESOURCE, action: 'viewPurchasePrice',
  });
  const salesPrice = useCan({
    resource: ITEMS_RESOURCE, action: 'viewSalesPrice',
  });
  const stockView = useCan({
    resource: { type: 'composite', id: 'inventory' }, action: 'stockView',
  });
  // 地址栏里的标签不认识（或没带）时，退到第一个。
  const requested = params.get('view') ?? 'list';
  const current: ItemView = (VIEWS as readonly string[]).includes(requested)
    ? (requested as ItemView)
    : 'list';
  const access: ListAccess = {
    canView: view.can,
    canManage: manage.can,
    pending: view.isPending || manage.isPending,
  };
  // 列表状态提到页级：页头导出与表格行出自同一份已加载数据，不是两次请求。
  const list = useEntityList<Item>({
    path: 'items',
    filterKeys: ITEM_FILTER_KEYS,
    inactiveParam: 'status',
    enabled: view.can && current === 'list',
    pending: access.pending,
  });
  // RS-ITM-004：列与 item-list 的表格列同顺序、同表头；行末操作列不是数据，不导出。
  const exportColumns = useMemo<ExportColumn<Item>[]>(() => [
    { key: 'code', label: t('erp.fields.code'), value: (row) => row.code },
    { key: 'name', label: t('erp.fields.name'), value: (row) => row.name },
    { key: 'spec', label: t('items.columns.spec'), value: (row) => row.spec },
    { key: 'itemType', label: t('erp.fields.type'), value: (row) => row.itemType },
    { key: 'categoryCode', label: t('items.columns.category'), value: (row) => row.categoryCode },
    { key: 'unitCode', label: t('items.columns.unit'), value: (row) => row.unitCode },
    ...(stockView.can
      ? [{
        key: 'currentStock',
        label: t('items.columns.currentStock'),
        value: (row: Item) => row.currentStock,
      }]
      : []),
    { key: 'englishName', label: t('items.columns.englishName'), value: (row) => row.englishName },
    { key: 'stockMin', label: t('items.columns.stockMin'), value: (row) => row.stockMin },
    { key: 'stockMax', label: t('items.columns.stockMax'), value: (row) => row.stockMax },
    ...(purchasePrice.can
      ? [{
        key: 'basePurchasePrice',
        label: t('items.columns.basePurchasePrice'),
        value: (row: Item) => row.basePurchasePrice,
      }]
      : []),
    ...(salesPrice.can
      ? [{
        key: 'baseSalesPrice',
        label: t('items.columns.baseSalesPrice'),
        value: (row: Item) => row.baseSalesPrice,
      }]
      : []),
    { key: 'barcode', label: t('items.columns.barcode'), value: (row) => row.barcode },
    { key: 'brand', label: t('items.columns.brand'), value: (row) => row.brand },
    {
      key: 'manufacturerModel',
      label: t('items.columns.manufacturerModel'),
      value: (row) => row.manufacturerModel,
    },
    { key: 'auxUnitCode', label: t('items.columns.auxUnit'), value: (row) => row.auxUnitCode },
    { key: 'unitRatio', label: t('items.columns.unitRatio'), value: (row) => row.unitRatio },
    {
      key: 'purchaseLeadDays',
      label: t('items.columns.purchaseLeadDays'),
      value: (row) => row.purchaseLeadDays,
    },
    { key: 'status', label: t('erp.fields.status'), value: (row) => row.status },
  ], [t, purchasePrice.can, salesPrice.can, stockView.can]);

  const tabs: readonly ListTab[] = [
    { key: 'list', label: t('items.view.list') },
    { key: 'units', label: t('items.view.units') },
    { key: 'categories', label: t('items.view.categories') },
  ];
  const [newLink, newLabel] =
    current === 'units'
      ? ['/items/units/new', t('items.units.newTitle')]
      : current === 'categories'
        ? ['/items/categories/new', t('items.categories.newTitle')]
        : ['/items/new', t('items.form.newTitle')];
  const canOpenNew =
    current === 'list' ? create.can || manage.can : manage.can;

  return (
    <ListPage
      title={t('items.title')}
      description={t('items.description')}
      actions={
        <div className='flex flex-wrap items-center gap-2'>
          {canOpenNew ? (
            <NewButton to={`${newLink}${location.search}`} label={newLabel} />
          ) : null}
          {view.can ? (
            <ListImportExport
              kind='items'
              columns={exportColumns}
              rows={list.rows}
              canImport={importAccess.can}
              disabled={list.loading}
            />
          ) : null}
        </div>
      }
      tabs={
        <ListTabs
          items={tabs}
          value={current}
          onChange={(key) =>
            setParams(
              (old) => {
                const next = new URLSearchParams(old);
                for (const reset of TAB_RESET_KEYS) next.delete(reset);
                next.set('view', key);
                return next;
              },
              { replace: true },
            )
          }
        />
      }
    >
      {current === 'list' ? (
        <ItemList {...access} list={list} />
      ) : current === 'units' ? (
        <UnitList {...access} />
      ) : (
        <CategoryList {...access} />
      )}
      {/* 新建、编辑的路由对话框与详情抽屉从这里出来。 */}
      <Outlet />
    </ListPage>
  );
}
