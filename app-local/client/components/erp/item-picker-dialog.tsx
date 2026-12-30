/**
 * 明细物料的模态选择器（R-120 ①⑧）：服务端 q 搜索 items/options，列编码/名称/规格/单位/状态；
 * 右栏按 GET /items/:id 看单条详情。库存与采购价只在会话有对应动作时显示，否则写明「无查看权限」。
 */
import { useApiClient } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
} from 'react';

import {
  DataSelectDialog,
  type DataSelectColumn,
  type DataSelectPage,
  type DataSelectQuery,
} from './data-select-dialog.js';

export interface ItemOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unit: string;
  /** 注入的当前旧物料才带状态；options 只回在用物料，缺省就是在用。 */
  readonly status?: 'active' | 'inactive';
  /** RS-SAL-005：明细里要显示的五个物品属性与首图随选项一起回，选中后不用再逐行请求。 */
  readonly englishName?: string | null;
  readonly brand?: string | null;
  readonly manufacturerModel?: string | null;
  readonly barcode?: string | null;
  readonly categoryCode?: string | null;
  readonly itemImageFileId?: string | null;
}

interface ItemDetail {
  readonly id?: string;
  readonly code?: string;
  readonly name?: string;
  readonly spec?: string | null;
  readonly unitCode?: string;
  readonly categoryCode?: string | null;
  readonly barcode?: string | null;
  readonly brand?: string | null;
  readonly manufacturerModel?: string | null;
  readonly purchaseLeadDays?: number | null;
  readonly currentStock?: number;
  readonly stockStatus?: string;
  readonly basePurchasePrice?: number | null;
}

function ItemDetailPanel({ row }: { readonly row: ItemOption }): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const canStock = useCan({
    resource: { type: 'composite', id: 'inventory' },
    action: 'stockView',
  }).can;
  const canPurchasePrice = useCan({
    resource: { type: 'composite', id: 'items' },
    action: 'viewPurchasePrice',
  }).can;
  const [loaded, setLoaded] = useState<{
    readonly key: string;
    readonly item?: ItemDetail;
    readonly failed?: boolean;
  }>();

  useEffect(() => {
    const controller = new AbortController();
    void api
      .request<ItemDetail>({
        path: `items/${encodeURIComponent(row.id)}`,
        signal: controller.signal,
      })
      .then((item) => {
        if (!controller.signal.aborted) setLoaded({ key: row.id, item });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoaded({ key: row.id, failed: true });
      });
    return () => controller.abort();
  }, [api, row.id]);

  const current = loaded?.key === row.id ? loaded : undefined;
  const detail = current?.item;
  const loading = current === undefined;
  const failed = current?.failed === true;
  const text = (value: string | number | null | undefined): string =>
    value === null || value === undefined || value === '' ? '—' : String(value);
  const fields: readonly { readonly key: string; readonly label: string; readonly value: string }[] = [
    { key: 'code', label: t('erp.fields.code'), value: text(detail?.code ?? row.code) },
    { key: 'name', label: t('erp.fields.name'), value: text(detail?.name ?? row.name) },
    { key: 'spec', label: t('items.columns.spec'), value: text(detail?.spec ?? row.spec) },
    { key: 'unit', label: t('orderDocs.fields.unit'), value: text(row.unit || detail?.unitCode) },
    {
      key: 'category',
      label: t('orderDocs.fields.category'),
      value: text(detail?.categoryCode ?? row.categoryCode),
    },
    { key: 'barcode', label: t('orderDocs.fields.barcode'), value: text(detail?.barcode ?? row.barcode) },
    { key: 'brand', label: t('items.columns.brand'), value: text(detail?.brand ?? row.brand) },
    {
      key: 'manufacturerModel',
      label: t('items.columns.manufacturerModel'),
      value: text(detail?.manufacturerModel ?? row.manufacturerModel),
    },
    {
      key: 'purchaseLeadDays',
      label: t('items.columns.purchaseLeadDays'),
      value: text(detail?.purchaseLeadDays),
    },
  ];
  const stockValue = canStock
    ? text(detail?.currentStock)
    : t('erp.pick.noPermission');
  const priceValue = canPurchasePrice
    ? text(detail?.basePurchasePrice)
    : t('erp.pick.noPermission');

  return (
    <div className='flex flex-col gap-2'>
      <p className='text-sm font-medium'>{`${row.code} ${row.name}`}</p>
      {loading ? (
        <p className='text-xs text-muted-foreground'>{t('erp.pick.detailLoading')}</p>
      ) : null}
      {failed ? (
        <p className='text-xs text-muted-foreground'>{t('erp.pick.detailFailed')}</p>
      ) : null}
      <dl className='flex flex-col gap-2 text-sm'>
        {fields.map((field) => (
          <div key={field.key} className='flex flex-col gap-0.5'>
            <dt className='text-xs text-muted-foreground'>{field.label}</dt>
            <dd className='break-words'>{field.value}</dd>
          </div>
        ))}
        <div className='flex flex-col gap-0.5'>
          <dt className='text-xs text-muted-foreground'>{t('erp.pick.stock')}</dt>
          <dd className='break-words'>{stockValue}</dd>
        </div>
        <div className='flex flex-col gap-0.5'>
          <dt className='text-xs text-muted-foreground'>{t('erp.pick.purchasePrice')}</dt>
          <dd className='break-words'>{priceValue}</dd>
        </div>
      </dl>
    </div>
  );
}

export function ItemPickerDialog({
  open,
  onOpenChange,
  known,
  title,
  onPick,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly known?: ItemOption | null;
  /** 换物料时标题可写成「更换物料」；不传就是「选择物料」。 */
  readonly title?: string;
  readonly onPick: (item: ItemOption) => void;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const fetchPage = useCallback(
    async (
      query: DataSelectQuery,
      signal: AbortSignal,
    ): Promise<DataSelectPage<ItemOption>> => {
      const search = new URLSearchParams({
        page: String(query.page),
        pageSize: String(query.pageSize),
      });
      if (query.q.trim() !== '') search.set('q', query.q.trim());
      const page = await api.request<{
        readonly items?: readonly ItemOption[];
        readonly total?: number;
      }>({
        path: `items/options?${search.toString()}`,
        signal,
      });
      const items = page.items ?? [];
      const pinned = known ?? null;
      const pinnedMissing =
        query.page === 1 &&
        pinned !== null &&
        !items.some((row) => row.id === pinned.id);
      return {
        items: pinnedMissing ? [pinned, ...items] : items,
        total: page.total ?? items.length,
      };
    },
    [api, known],
  );

  const columns = useMemo<readonly DataSelectColumn<ItemOption>[]>(
    () => [
      { id: 'code', header: t('erp.fields.code'), cell: (row) => row.code },
      { id: 'name', header: t('erp.fields.name'), cell: (row) => row.name },
      {
        id: 'spec',
        header: t('items.columns.spec'),
        cell: (row) => row.spec ?? '—',
      },
      {
        id: 'unit',
        header: t('orderDocs.fields.unit'),
        cell: (row) => row.unit,
      },
      {
        id: 'status',
        header: t('erp.fields.status'),
        cell: (row) =>
          t(row.status === 'inactive' ? 'erp.status.inactive' : 'erp.status.active'),
      },
    ],
    [t],
  );

  return (
    <DataSelectDialog<ItemOption>
      open={open}
      onOpenChange={onOpenChange}
      title={title ?? t('erp.partyPick.titleItem')}
      columns={columns}
      getRowId={(row) => row.id}
      detail={(row) => <ItemDetailPanel row={row} />}
      fetchPage={fetchPage}
      searchLabel={t('erp.partyPick.search')}
      emptyMessage={t('erp.archiveSelect.empty')}
      isRowPickable={(row) => row.status !== 'inactive'}
      onPick={onPick}
    />
  );
}
