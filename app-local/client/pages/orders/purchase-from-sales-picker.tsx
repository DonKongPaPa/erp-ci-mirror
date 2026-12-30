import { useApiClient } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useCallback, useMemo, useState, type ReactElement } from 'react';

import {
  DataSelectDialog,
  type DataSelectColumn,
  type DataSelectPage,
  type DataSelectQuery,
} from '#components/erp/data-select-dialog';
import { DateField } from '#components/erp/date-field';
import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';

import type { PurchaseOption } from './client.js';

/**
 * R-021 条目 8：采购订单新建页「从销售订单选择」。
 * 读销售订单上的窄读动作：只有单号、日期、物品与数量；没有客户、价格、金额与联系方式。
 * 选中后把该订单的明细行带进采购草稿，单价留空由采购补。
 * R-120 第二片：迁到共享的模态数据选择器外壳（筛选条 + 左表 + 右栏详情 + 选择）。
 */
export function PurchaseFromSalesDialog({
  open,
  onOpenChange,
  onPick,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPick: (option: PurchaseOption) => void;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const [filters, setFilters] = useState({ orderNo: '', from: '', to: '' });
  const [applied, setApplied] = useState({ orderNo: '', from: '', to: '' });
  const apply = (): void => {
    setApplied({
      orderNo: filters.orderNo.trim(),
      from: filters.from,
      to: filters.to,
    });
  };
  const fetchPage = useCallback(
    async (
      query: DataSelectQuery,
      signal: AbortSignal,
    ): Promise<DataSelectPage<PurchaseOption>> => {
      const search = new URLSearchParams({
        page: String(query.page),
        pageSize: String(query.pageSize),
      });
      if (applied.orderNo !== '') search.set('orderNo', applied.orderNo);
      if (applied.from !== '') search.set('from', applied.from);
      if (applied.to !== '') search.set('to', applied.to);
      const page = await api.request<{
        readonly items?: readonly PurchaseOption[];
        readonly total?: number;
      }>({
        path: `sales-orders/purchase-options?${search.toString()}`,
        signal,
      });
      const items = page.items ?? [];
      return { items, total: page.total ?? items.length };
    },
    [api, applied.orderNo, applied.from, applied.to],
  );

  const columns = useMemo<readonly DataSelectColumn<PurchaseOption>[]>(
    () => [
      {
        id: 'orderNo',
        header: t('orderDocs.fields.orderNo'),
        cell: (row) => (
          <span className='font-medium tabular-nums'>{row.orderNo}</span>
        ),
      },
      {
        id: 'orderDate',
        header: t('orderDocs.fields.orderDate'),
        cell: (row) => row.orderDate,
      },
      {
        id: 'itemSummary',
        header: t('orderDocs.fields.itemSummary'),
        cell: (row) => {
          const items = row.itemSummary ?? [];
          if (items.length === 0) return '—';
          const names = items.slice(0, 3).map((one) => `${one.code} ${one.name}`);
          return (
            <span title={items.map((one) => `${one.code} ${one.name}`).join('\n')}>
              {names.join('、')}
              {items.length > 3 ? ` +${items.length - 3}` : ''}
            </span>
          );
        },
      },
      {
        id: 'qty',
        header: t('orderDocs.fields.qty'),
        cell: (row) => (
          <span className='tabular-nums'>
            {row.lines.reduce((sum, line) => sum + line.qty, 0)}
          </span>
        ),
      },
    ],
    [t],
  );

  const filterInput = (
    name: 'orderNo',
    label: string,
  ): ReactElement => (
    <label className='flex min-w-40 flex-col gap-1 text-sm'>
      <span className='font-medium'>{label}</span>
      <Input
        aria-label={label}
        value={filters[name]}
        onChange={(event) =>
          setFilters((old) => ({ ...old, [name]: event.target.value }))
        }
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            apply();
          }
        }}
      />
    </label>
  );

  return (
    <DataSelectDialog<PurchaseOption>
      open={open}
      onOpenChange={onOpenChange}
      title={t('orderDocs.pickSalesOrderTitle')}
      description={t('orderDocs.pickSalesOrderHint')}
      filters={
        <>
          {filterInput('orderNo', t('orderDocs.fields.orderNo'))}
          <label className='flex min-w-40 flex-col gap-1 text-sm'>
            <span className='font-medium'>{t('orderDocs.filters.createdFrom')}</span>
            <DateField
              ariaLabel={t('orderDocs.filters.createdFrom')}
              value={filters.from}
              onChange={(next) => setFilters((old) => ({ ...old, from: next }))}
            />
          </label>
          <label className='flex min-w-40 flex-col gap-1 text-sm'>
            <span className='font-medium'>{t('orderDocs.filters.createdTo')}</span>
            <DateField
              ariaLabel={t('orderDocs.filters.createdTo')}
              value={filters.to}
              onChange={(next) => setFilters((old) => ({ ...old, to: next }))}
            />
          </label>
          <Button type='button' variant='outline' onClick={apply}>
            {t('erp.list.filters')}
          </Button>
        </>
      }
      columns={columns}
      getRowId={(row) => row.id}
      detail={(row) => (
        <div className='flex flex-col gap-2 text-sm'>
          <p className='font-medium tabular-nums'>{row.orderNo}</p>
          <dl className='flex flex-col gap-2'>
            <div className='flex flex-col gap-0.5'>
              <dt className='text-xs text-muted-foreground'>
                {t('orderDocs.fields.orderDate')}
              </dt>
              <dd>{row.orderDate}</dd>
            </div>
            <div className='flex flex-col gap-0.5'>
              <dt className='text-xs text-muted-foreground'>
                {t('orderDocs.fields.qty')}
              </dt>
              <dd className='tabular-nums'>
                {row.lines.reduce((sum, line) => sum + line.qty, 0)}
              </dd>
            </div>
            <div className='flex flex-col gap-0.5'>
              <dt className='text-xs text-muted-foreground'>
                {t('orderDocs.fields.itemSummary')}
              </dt>
              <dd className='flex flex-col gap-0.5'>
                {row.lines.length === 0 ? (
                  '—'
                ) : (
                  row.lines.map((line) => (
                    <span
                      key={`${line.itemId}\u0000${line.itemCode}\u0000${line.spec ?? ''}\u0000${line.qty}`}
                      className='break-words'
                    >
                      {`${line.itemCode} ${line.itemName} × ${line.qty}`}
                    </span>
                  ))
                )}
              </dd>
            </div>
          </dl>
        </div>
      )}
      fetchPage={fetchPage}
      emptyMessage={t('orderDocs.noSalesOrdersToPick')}
      onPick={onPick}
    />
  );
}
