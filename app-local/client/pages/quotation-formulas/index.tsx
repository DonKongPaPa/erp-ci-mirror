import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { CellContext, ColumnDef } from '@tanstack/react-table';
import { useMemo, useState, type ReactElement } from 'react';
import { Link, Outlet } from 'react-router';

import { DataTable } from '#components/data-table';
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
import { useOptionPage } from '#components/erp/options';
import { RowActions } from '#components/row-actions';

import { formatDateTime } from '../stock/format.js';
import type { QuotationFormula } from './client.js';
import { QUOTATION_CONFIGS_RESOURCE } from './page-id.js';

const DASH = <span className='text-muted-foreground'>—</span>;
const editLink = (formula: QuotationFormula) =>
  `/quotation-formulas/${encodeURIComponent(formula.id)}/edit`;

/**
 * 报价公式列表（`/quotation-formulas`，R-022 复刻补齐第 7 条）：物品可筛选，
 * 行内「编辑」打开公式弹窗（含只读预览与附件）。列表列照功能清单：
 * 公式名称、物品编号 / 名称 / 规格型号、新建时间、修改时间、操作。
 */
export default function QuotationFormulaListPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const view = useCan({ resource: QUOTATION_CONFIGS_RESOURCE, action: 'view' });
  const create = useCan({ resource: QUOTATION_CONFIGS_RESOURCE, action: 'create' });
  const update = useCan({ resource: QUOTATION_CONFIGS_RESOURCE, action: 'update' });
  const pending = view.isPending || create.isPending || update.isPending;
  const list = useEntityList<QuotationFormula>({
    path: 'quotation-formulas',
    filterKeys: ['itemId'],
    enabled: view.can,
    pending,
  });
  const items = useOptionPage<{
    readonly id: string; readonly code?: string; readonly name?: string;
  }>('items', view.can);
  const [expanded, setExpanded] = useState(false);
  const applied = list.filters.itemId ? 1 : 0;
  const showFilters = expanded || applied > 0;

  const columns = useMemo<ColumnDef<QuotationFormula>[]>(() => {
    const actions: ColumnDef<QuotationFormula> = {
      id: 'actions',
      header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
      cell: ({ row }: CellContext<QuotationFormula, unknown>) => (
        <RowActions
          label={t('erp.fields.actionsFor', { name: row.original.name })}
          actions={[
            {
              key: 'edit',
              label: t('erp.actions.edit'),
              render: <Link to={editLink(row.original)} />,
            },
          ]}
        />
      ),
    };
    return [
      {
        id: 'name',
        header: t('quotationFormulas.fields.name'),
        cell: ({ row }) => <span className='font-medium'>{row.original.name}</span>,
      },
      {
        id: 'item',
        header: t('quotationFormulas.fields.item'),
        cell: ({ row }) =>
          row.original.item === null ? DASH : (
            <span className='flex min-w-0 flex-col'>
              <span className='font-medium tabular-nums'>
                {row.original.item.code}
              </span>
              <span className='wrap-anywhere'>{row.original.item.name}</span>
              {row.original.item.spec === null ? null : (
                <span className='text-muted-foreground'>{row.original.item.spec}</span>
              )}
            </span>
          ),
      },
      {
        id: 'resultCode',
        header: t('quotationFormulas.fields.resultCode'),
        cell: ({ row }) => row.original.resultCode,
      },
      {
        id: 'decimalPlaces',
        header: t('quotationFormulas.fields.decimalPlaces'),
        cell: ({ row }) => (
          <span className='tabular-nums'>{row.original.decimalPlaces}</span>
        ),
      },
      {
        id: 'createdAt',
        header: t('quotationFormulas.fields.createdAt'),
        cell: ({ row }) => formatDateTime(row.original.createdAt, locale),
      },
      {
        id: 'updatedAt',
        header: t('quotationFormulas.fields.updatedAt'),
        cell: ({ row }) => formatDateTime(row.original.updatedAt, locale),
      },
      ...(update.can ? [actions] : []),
    ];
  }, [t, locale, update.can]);

  const skeleton = list.skeleton;
  return (
    <ListPage
      title={t('quotationFormulas.title')}
      description={t('quotationFormulas.description')}
      actions={
        create.can ? (
          <NewButton
            to='/quotation-formulas/new'
            label={t('quotationFormulas.actions.new')}
          />
        ) : undefined
      }
    >
      <DataTable<QuotationFormula>
        columns={
          skeleton
            ? skeletonColumns(columns, (row) => t('erp.list.loadingRow', { row }), update.can)
            : columns
        }
        data={skeleton ? skeletonRows<QuotationFormula>(SKELETON_ROW_COUNT) : list.rows}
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
        emptyMessage={t('quotationFormulas.empty')}
        search={
          <ListSearch
            value={list.q}
            onSearch={list.setSearch}
            label={t('quotationFormulas.searchLabel')}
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
                label={t('quotationFormulas.filters.item')}
                value={list.filters.itemId ?? ''}
                options={(items.items ?? []).map((item) => ({
                  value: item.id,
                  label: item.code
                    ? `${item.code} ${item.name ?? ''}`
                    : item.name ?? item.id,
                }))}
                onChange={(value) => list.setFilter('itemId', value)}
              />
            </FilterRow>
          ) : undefined
        }
      />
      <Outlet />
    </ListPage>
  );
}
