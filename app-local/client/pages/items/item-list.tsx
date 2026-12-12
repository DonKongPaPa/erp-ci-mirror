import { useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useUserPreference } from '@nocobase/app-plugin-users/client/preferences';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { Link, useLocation } from 'react-router';

import {
  ColumnConfigButton,
  type ColumnConfigColumn,
} from '#components/data-table';
import { ActiveBadge, TypeBadge } from '#components/erp/detail';
import {
  FilterRow,
  FilterToggle,
  IncludeInactiveFilter,
  ListSearch,
  SelectFilter,
  type FilterOption,
} from '#components/erp/list-page';
import type { useEntityList } from '#components/erp/list-state';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';

import { ItemsClient, type Item } from './client.js';
import { categoryName, unitName, useItemDictionaries } from './dictionaries.js';
import { EntityTable } from './entity-table.js';
import { itemTypeLabel } from './model.js';
import { ITEMS_RESOURCE, type ListAccess } from './page-id.js';
import { useStatusChange } from './status-change.js';

const DASH = <span className='text-muted-foreground'>—</span>;

/** 基准价与物品详情同一口径：Intl 的货币格式，随语言显示 ¥ / CN¥。 */
function moneyText(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'CNY',
    minimumFractionDigits: 2,
  }).format(value);
}
type ItemListView = ReturnType<typeof useEntityList<Item>>;
const detailLink = (item: Item, search = '') =>
  `/items/${encodeURIComponent(item.id)}${search}`;

/** 手机视口；matchMedia 不可用时按桌面处理，不给测试环境添前置条件。 */
function usePhone(): boolean {
  const [phone, setPhone] = useState(
    () =>
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(max-width: 767px)').matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(max-width: 767px)');
    const onChange = (): void => setPhone(mql.matches);
    mql.addEventListener?.('change', onChange);
    return () => mql.removeEventListener?.('change', onChange);
  }, []);
  return phone;
}
const editLink = (item: Item, search = '') =>
  `${detailLink(item, search)}/edit`;

/**
 * 物料清单这一张表（`/items`，默认标签）：首列点开详情抽屉，行尾「⋮」里是编辑、停用（启用）。
 * 已停用的物料只能先启用再改（契约的不变量 5），所以那一行只有「启用」。
 */
export function ItemList({
  canView,
  canManage,
  pending,
  list,
}: ListAccess & { readonly list: ItemListView }): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const location = useLocation();
  const api = useApiClient();
  const client = useMemo(() => new ItemsClient(api), [api]);
  const purchasePrice = useCan({
    resource: ITEMS_RESOURCE,
    action: 'viewPurchasePrice',
  });
  const salesPrice = useCan({
    resource: ITEMS_RESOURCE,
    action: 'viewSalesPrice',
  });
  // 当前库存列走仓管的库存读动作；没有这个动作的人整列不画。
  const stockView = useCan({
    resource: { type: 'composite', id: 'inventory' },
    action: 'stockView',
  });
  const dictionaries = useItemDictionaries(canView, pending);
  const isMobile = usePhone();
  const { ask, activate, dialog } = useStatusChange<Item>({
    change: (item, status) => client.update(item.id, { status }),
    nameOf: (item) => item.name,
    noun: t('items.noun.item'),
    description: t('items.deactivateDescription'),
    reload: list.reload,
  });
  // RS-ITM-005：隐藏列只记 id，存当前登录人的偏好；坏的旧值回落成全显示。
  const [hiddenColumns, setHiddenColumns] = useUserPreference<readonly string[]>(
    'items.columns',
    {
      defaultValue: [],
      parse: (value) =>
        Array.isArray(value) && value.every((one) => typeof one === 'string')
          ? value
          : undefined,
    },
  );
  const setService = useCallback(
    (item: Item): void => {
      void client.update(item.id, { itemType: 'service' }).then(list.reload);
    },
    [client, list.reload],
  );
  // 带着筛选进来（地址栏里有类型或分类）时展开行先打开，让人看得见当前值。
  const [expanded, setExpanded] = useState(() =>
    Boolean(
      list.filters.itemType ||
        list.filters.categoryCode ||
        list.filters.stockStatus ||
        list.filters.displayStatus,
    ),
  );

  const columns = useMemo<ColumnDef<Item>[]>(() => {
    const actions: ColumnDef<Item> = {
      // ui-component-exception: 1280 宽下内容区只有 953px，物料表需 1844px、溢出 891px，操作列在屏幕外；按 UX 阶段 3 设计固定在右侧，未溢出的列表不受影响（T1.5）。
      id: 'actions',
      meta: { sticky: 'right' },
      header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
      cell: ({ row }: CellContext<Item, unknown>) => {
        const item = row.original;
        return (
          <RowActions
            label={t('erp.fields.actionsFor', { name: item.name })}
            actions={[
              ...(item.status === 'active'
                ? [
                    {
                      key: 'edit',
                      label: t('erp.actions.edit'),
                      render: <Link to={editLink(item, location.search)} />,
                    },
                  ]
                : []),
              // RS-ITM-006：复制生成新编码的物品；停用物品也能复制。
              {
                key: 'copy',
                label: t('items.actions.copy'),
                onClick: () => {
                  void client.copy(item.id).then(list.reload);
                },
              },
              {
                key: 'viewStock',
                label: t('items.actions.viewStock'),
                render: (
                  <Link to={`/stock?itemId=${encodeURIComponent(item.id)}`} />
                ),
              },
              {
                key: 'supplierQuote',
                label: t('items.actions.supplierQuoteUnavailable'),
                disabled: true,
              },
              ...(item.itemType === 'service'
                ? []
                : [
                    {
                      key: 'setService',
                      label: t('items.actions.setService'),
                      onClick: () => setService(item),
                    },
                  ]),
              ...(item.status === 'active'
                ? [
                    {
                      key: 'deactivate',
                      label: t('erp.actions.deactivate'),
                      destructive: true,
                      onClick: () => ask(item),
                    },
                  ]
                : [
                    {
                      key: 'activate',
                      label: t('erp.actions.activate'),
                      onClick: () => activate(item),
                    },
                  ]),
            ]}
          />
        );
      },
    };
    return [
      {
        id: 'code',
        meta: { sticky: 'left' },
        header: t('erp.fields.code'),
        // 首列点开详情抽屉，列表还在后面。
        cell: ({ row }) => (
          <RecordLink to={detailLink(row.original, location.search)}>
            {row.original.code}
          </RecordLink>
        ),
      },
      {
        id: 'name',
        header: t('erp.fields.name'),
        cell: ({ row }) => row.original.name,
      },
      {
        id: 'spec',
        header: t('items.columns.spec'),
        cell: ({ row }) => row.original.spec ?? DASH,
      },
      {
        id: 'itemType',
        header: t('erp.fields.type'),
        cell: ({ row }) => (
          <TypeBadge>{itemTypeLabel(row.original.itemType, t)}</TypeBadge>
        ),
      },
      {
        id: 'categoryCode',
        header: t('items.columns.category'),
        cell: ({ row }) =>
          categoryName(dictionaries.data, row.original.categoryCode) ?? DASH,
      },
      {
        id: 'unitCode',
        header: t('items.columns.unit'),
        cell: ({ row }) => unitName(dictionaries.data, row.original.unitCode),
      },
      ...(stockView.can
        ? [
            {
              id: 'currentStock',
              header: t('items.columns.currentStock'),
              cell: ({ row }: CellContext<Item, unknown>) =>
                row.original.currentStock ?? DASH,
            },
          ]
        : []),
      {
        id: 'englishName',
        header: t('items.columns.englishName'),
        cell: ({ row }) => row.original.englishName ?? DASH,
      },
      {
        id: 'stockMin',
        header: t('items.columns.stockMin'),
        cell: ({ row }) => row.original.stockMin ?? DASH,
      },
      {
        id: 'stockMax',
        header: t('items.columns.stockMax'),
        cell: ({ row }) => row.original.stockMax ?? DASH,
      },
      ...(purchasePrice.can
        ? [
            {
              id: 'basePurchasePrice',
              header: t('items.columns.basePurchasePrice'),
              cell: ({ row }: CellContext<Item, unknown>) =>
                row.original.basePurchasePrice === null ||
                row.original.basePurchasePrice === undefined ? (
                  DASH
                ) : (
                  <span className='tabular-nums'>
                    {moneyText(row.original.basePurchasePrice, locale)}
                  </span>
                ),
            },
          ]
        : []),
      ...(salesPrice.can
        ? [
            {
              id: 'baseSalesPrice',
              header: t('items.columns.baseSalesPrice'),
              cell: ({ row }: CellContext<Item, unknown>) =>
                row.original.baseSalesPrice === null ||
                row.original.baseSalesPrice === undefined ? (
                  DASH
                ) : (
                  <span className='tabular-nums'>
                    {moneyText(row.original.baseSalesPrice, locale)}
                  </span>
                ),
            },
          ]
        : []),
      {
        id: 'barcode',
        header: t('items.columns.barcode'),
        cell: ({ row }) => row.original.barcode ?? DASH,
      },
      {
        id: 'brand',
        header: t('items.columns.brand'),
        cell: ({ row }) => row.original.brand ?? DASH,
      },
      {
        id: 'manufacturerModel',
        header: t('items.columns.manufacturerModel'),
        cell: ({ row }) => row.original.manufacturerModel ?? DASH,
      },
      {
        id: 'auxUnitCode',
        header: t('items.columns.auxUnit'),
        cell: ({ row }) =>
          row.original.auxUnitCode === null
            ? DASH
            : unitName(dictionaries.data, row.original.auxUnitCode),
      },
      {
        id: 'unitRatio',
        header: t('items.columns.unitRatio'),
        cell: ({ row }) => row.original.unitRatio ?? DASH,
      },
      {
        id: 'purchaseLeadDays',
        header: t('items.columns.purchaseLeadDays'),
        cell: ({ row }) => row.original.purchaseLeadDays ?? DASH,
      },
      {
        id: 'status',
        header: t('erp.fields.status'),
        cell: ({ row }) => (
          <ActiveBadge active={row.original.status === 'active'} />
        ),
      },
      // 没有写权限的人整列操作都不画。
      ...(canManage ? [actions] : []),
    ];
  }, [
    t,
    locale,
    location.search,
    canManage,
    dictionaries.data,
    ask,
    activate,
    purchasePrice.can,
    salesPrice.can,
    stockView.can,
    client,
    setService,
    list.reload,
  ]);

  // RS-ITM-005：首列编码与行末操作始终显示，其余列按偏好勾选。
  const configurableColumns: readonly ColumnConfigColumn[] = columns
    .filter((column) =>
      column.id !== undefined && column.id !== 'code' && column.id !== 'actions',
    )
    .map((column) => ({
      id: column.id!,
      label: typeof column.header === 'string' ? column.header : column.id!,
    }));
  const visibleColumns = columns.filter(
    (column) =>
      column.id === undefined ||
      column.id === 'code' ||
      column.id === 'actions' ||
      !hiddenColumns.includes(column.id),
  );
  const columnConfig = (
    <ColumnConfigButton
      columns={configurableColumns}
      hiddenIds={hiddenColumns}
      onChange={setHiddenColumns}
    />
  );

  const typeOptions: readonly FilterOption[] = [
    { value: 'material', label: itemTypeLabel('material', t) },
    { value: 'product', label: itemTypeLabel('product', t) },
    { value: 'service', label: itemTypeLabel('service', t) },
  ];
  const categoryFilter = list.filters.categoryCode ?? '';
  const categoryOptions = useMemo<FilterOption[]>(() => {
    const options = (dictionaries.data?.categories ?? []).map((category) => ({
      value: category.code,
      label: `${category.code} ${category.name}`,
    }));
    // 地址栏里的分类不在字典里（超过第一页）时也列出来，看得见当前值。
    if (
      categoryFilter &&
      !options.some((option) => option.value === categoryFilter)
    )
      options.push({ value: categoryFilter, label: categoryFilter });
    return options;
  }, [dictionaries.data, categoryFilter]);
  const applied = [
    list.filters.itemType,
    list.filters.categoryCode,
    list.filters.stockStatus,
    list.filters.displayStatus,
  ].filter(Boolean).length;
  const stockOptions: readonly FilterOption[] = [
    { value: 'belowMin', label: t('items.filters.stockStatusValue.belowMin') },
    { value: 'aboveMax', label: t('items.filters.stockStatusValue.aboveMax') },
    { value: 'normal', label: t('items.filters.stockStatusValue.normal') },
    // R-086 第三批复刻：负库存单独一档，正常业务下为空列表。
    { value: 'negative', label: t('items.filters.stockStatusValue.negative') },
  ];
  const displayOptions: readonly FilterOption[] = [
    { value: 'active', label: t('items.filters.displayStatusValue.active') },
    { value: 'inactive', label: t('items.filters.displayStatusValue.inactive') },
  ];

  return (
    <>
      <EntityTable
        list={list}
        columns={visibleColumns}
        canManage={canManage}
        getRowId={(item) => item.id}
        empty={t('items.empty')}
        search={
          <ListSearch
            value={list.q}
            onSearch={list.setSearch}
            label={t('items.searchLabel')}
          />
        }
        toolbar={
          <>
            <FilterToggle
              expanded={expanded}
              applied={applied}
              onClick={() => setExpanded((old) => !old)}
            />
            <IncludeInactiveFilter
              checked={list.includeInactive}
              onCheckedChange={list.setIncludeInactive}
            />
            {isMobile ? null : columnConfig}
          </>
        }
        filterPanel={
          expanded ? (
            <FilterRow>
              {isMobile ? columnConfig : null}
              <SelectFilter
                label={t('items.filters.itemType')}
                value={list.filters.itemType ?? ''}
                options={typeOptions}
                onChange={(value) => list.setFilter('itemType', value)}
              />
              <SelectFilter
                label={t('items.filters.category')}
                value={categoryFilter}
                options={categoryOptions}
                onChange={(value) => list.setFilter('categoryCode', value)}
              />
              <SelectFilter
                label={t('items.filters.stockStatus')}
                value={list.filters.stockStatus ?? ''}
                options={stockOptions}
                onChange={(value) => list.setFilter('stockStatus', value)}
              />
              <SelectFilter
                label={t('items.filters.displayStatus')}
                value={list.filters.displayStatus ?? ''}
                options={displayOptions}
                onChange={(value) => list.setFilter('displayStatus', value)}
              />
            </FilterRow>
          ) : undefined
        }
      />
      {dialog}
    </>
  );
}
