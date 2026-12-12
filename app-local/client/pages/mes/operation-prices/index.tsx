import { labelOrDash } from '../../../lib/display-values.js';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, type ReactElement } from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { DataTable } from '#components/data-table';
import { ListPage, ListSearch, NewButton } from '#components/erp/list-page';
import {
  SKELETON_ROW_COUNT,
  skeletonColumns,
  skeletonRows,
} from '#components/erp/list-skeleton';
import { useEntityList } from '#components/erp/list-state';
import { RowActions } from '#components/row-actions';
import { Skeleton } from '#components/ui/skeleton';

import type { PriceRow } from '../client.js';
import { formatAmount } from '../../orders/model.js';
import { MES_ENDPOINTS, MES_PATHS, MES_RESOURCE } from '../page-id.js';

const DASH = <span className='text-muted-foreground'>—</span>;

/**
 * 工价页：读用 view 或 priceView 任一，列与 includePrice 只看 priceView；
 * 写走按 (itemId, operationId) 的 upsert，编辑入口把这一对带到新建对话框里预填。
 */
export default function MesOperationPricesPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const location = useLocation();
  const view = useCan({ resource: MES_RESOURCE, action: 'view' });
  const priceView = useCan({ resource: MES_RESOURCE, action: 'priceView' });
  const maintain = useCan({ resource: MES_RESOURCE, action: 'maintain' });
  const pending = view.isPending || priceView.isPending;
  const canRead = view.can || priceView.can;
  const showPrice = priceView.can;
  const fixed = showPrice ? { includePrice: 'true' } : undefined;
  const list = useEntityList<PriceRow>({
    path: MES_ENDPOINTS.operationPrices,
    fixed,
    enabled: canRead,
    pending,
  });

  const columns = useMemo<ColumnDef<PriceRow>[]>(() => {
    const actions: ColumnDef<PriceRow> = {
      id: 'actions',
      header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
      cell: ({ row }) => {
        const one = row.original;
        const search = new URLSearchParams({
          itemId: one.itemId,
          operationId: one.operationId,
          unitPrice:
            one.unitPrice === null || one.unitPrice === undefined
              ? ''
              : String(one.unitPrice),
          note: one.note ?? '',
        });
        return (
          <RowActions
            label={t('erp.fields.actionsFor', {
              name: `${labelOrDash(one.item?.code, labelOrDash(one.itemId))} / ${labelOrDash(one.operation?.code, labelOrDash(one.operationId))}`,
            })}
            actions={[
              maintain.can
                ? {
                    key: 'edit',
                    label: t('erp.actions.edit'),
                    render: (
                      <Link
                        to={{
                          pathname: `${MES_PATHS.operationPrices}/new`,
                          search: `?${search.toString()}`,
                        }}
                      />
                    ),
                  }
                : null,
            ]}
          />
        );
      },
    };
    const base: ColumnDef<PriceRow>[] = [
      {
        id: 'itemId',
        header: t('mesSettings.fields.itemId'),
        cell: ({ row }) => (
          <span className='font-medium tabular-nums'>
            {row.original.item
              ? `${row.original.item.code} ${row.original.item.name}`
              : labelOrDash(row.original.itemId)}
          </span>
        ),
      },
      {
        id: 'operationId',
        header: t('mesSettings.fields.operationId'),
        cell: ({ row }) => (
          <span className='tabular-nums'>
            {row.original.operation
              ? `${row.original.operation.code} ${row.original.operation.name}`
              : labelOrDash(row.original.operationId)}
          </span>
        ),
      },
      ...(showPrice
        ? [
            {
              id: 'unitPrice',
              header: t('mesSettings.fields.unitPrice'),
              cell: ({ row }: { row: { original: PriceRow } }) =>
                row.original.unitPrice === null ||
                row.original.unitPrice === undefined
                  ? DASH
                  : formatAmount(row.original.unitPrice, locale),
            } as ColumnDef<PriceRow>,
          ]
        : []),
      {
        id: 'note',
        header: t('erp.fields.note'),
        cell: ({ row }) => row.original.note ?? DASH,
      },
    ];
    if (maintain.can) base.push(actions);
    return base;
  }, [t, locale, showPrice, maintain.can]);

  const skeleton = list.skeleton;
  const newTo = `${MES_PATHS.operationPrices}/new${location.search}`;
  return (
    <ListPage
      title={t('mesSettings.operationPrices.title')}
      description={t('mesSettings.operationPrices.description')}
      actions={
        maintain.can ? (
          <NewButton
            to={newTo}
            label={t('mesSettings.operationPrices.actions.new')}
          />
        ) : undefined
      }
    >
      <DataTable<PriceRow>
        columns={
          skeleton
            ? skeletonColumns(
                columns,
                (row) => t('erp.list.loadingRow', { row }),
                maintain.can,
              )
            : columns
        }
        data={skeleton ? skeletonRows<PriceRow>(SKELETON_ROW_COUNT) : list.rows}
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
        onClearFilters={list.clearable ? list.clearFilters : undefined}
        filtered={list.filtered}
        pagination={!skeleton}
        showSelectedCount={false}
        emptyMessage={t('mesSettings.operationPrices.empty')}
        emptyAction={
          maintain.can ? (
            <NewButton
              to={newTo}
              label={t('mesSettings.operationPrices.actions.new')}
            />
          ) : undefined
        }
        renderCard={
          skeleton
            ? () => (
                <div className='flex flex-col gap-3 rounded-lg border border-border bg-card p-4'>
                  <Skeleton className='h-5 w-2/5' />
                </div>
              )
            : (row, card) => (
                <article className='flex items-start justify-between gap-2 rounded-lg border border-border bg-card p-4 text-sm'>
                  <div className='flex flex-col gap-1'>
                    <span className='font-medium tabular-nums'>
                      {row.original.item ? `${row.original.item.code} ${row.original.item.name}` : labelOrDash(row.original.itemId)}
                    </span>
                    <span className='text-muted-foreground tabular-nums'>
                      {row.original.operation ? `${row.original.operation.code} ${row.original.operation.name}` : labelOrDash(row.original.operationId)}
                    </span>
                    {showPrice ? (
                      <span className='tabular-nums'>
                        {row.original.unitPrice === null ||
                        row.original.unitPrice === undefined
                          ? DASH
                          : formatAmount(row.original.unitPrice, locale)}
                      </span>
                    ) : null}
                  </div>
                  {card.actions}
                </article>
              )
        }
        search={
          <ListSearch
            value={list.q}
            onSearch={list.setSearch}
            label={t('mesSettings.operationPrices.search')}
          />
        }
      />
      <Outlet />
    </ListPage>
  );
}
