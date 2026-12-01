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
import { RowActions } from '#components/row-actions';

import { formatDateTime, formatQty } from '../stock/format.js';
import type { QuotationInputMode, QuotationParam } from './client.js';
import { QUOTATION_CONFIGS_RESOURCE } from './page-id.js';

const DASH = <span className='text-muted-foreground'>—</span>;
const INPUT_MODES: readonly QuotationInputMode[] = ['manual', 'auto'];
const editLink = (param: QuotationParam) =>
  `/quotation-params/${encodeURIComponent(param.id)}/edit`;

/**
 * 报价参数列表（`/quotation-params`，R-022 复刻补齐第 7 条）：新建弹窗在行内与页头。
 * 输入方式可筛选；最小 / 最大值四位小数，空值画短横线。
 */
export default function QuotationParamListPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const view = useCan({ resource: QUOTATION_CONFIGS_RESOURCE, action: 'view' });
  const create = useCan({ resource: QUOTATION_CONFIGS_RESOURCE, action: 'create' });
  const update = useCan({ resource: QUOTATION_CONFIGS_RESOURCE, action: 'update' });
  const pending = view.isPending || create.isPending || update.isPending;
  const list = useEntityList<QuotationParam>({
    path: 'quotation-params',
    filterKeys: ['inputMode'],
    enabled: view.can,
    pending,
  });
  const [expanded, setExpanded] = useState(false);
  const applied = list.filters.inputMode ? 1 : 0;
  const showFilters = expanded || applied > 0;

  const columns = useMemo<ColumnDef<QuotationParam>[]>(() => {
    const actions: ColumnDef<QuotationParam> = {
      id: 'actions',
      header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
      cell: ({ row }: CellContext<QuotationParam, unknown>) => (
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
    const bound = (value: number | null) =>
      value === null ? DASH : (
        <span className='tabular-nums'>{formatQty(value, locale)}</span>
      );
    return [
      {
        id: 'name',
        header: t('quotationParams.fields.name'),
        cell: ({ row }) => <span className='font-medium'>{row.original.name}</span>,
      },
      {
        id: 'unit',
        header: t('quotationParams.fields.unit'),
        cell: ({ row }) => row.original.unit,
      },
      {
        id: 'inputMode',
        header: t('quotationParams.fields.inputMode'),
        cell: ({ row }) => t(`quotationParams.inputModes.${row.original.inputMode}`),
      },
      { id: 'minValue', header: t('quotationParams.fields.minValue'), cell: ({ row }) => bound(row.original.minValue) },
      { id: 'maxValue', header: t('quotationParams.fields.maxValue'), cell: ({ row }) => bound(row.original.maxValue) },
      {
        id: 'createdAt',
        header: t('quotationParams.fields.createdAt'),
        cell: ({ row }) => formatDateTime(row.original.createdAt, locale),
      },
      {
        id: 'updatedAt',
        header: t('quotationParams.fields.updatedAt'),
        cell: ({ row }) => formatDateTime(row.original.updatedAt, locale),
      },
      ...(update.can ? [actions] : []),
    ];
  }, [t, locale, update.can]);

  const skeleton = list.skeleton;
  return (
    <ListPage
      title={t('quotationParams.title')}
      description={t('quotationParams.description')}
      actions={
        create.can ? (
          <NewButton to='/quotation-params/new' label={t('quotationParams.actions.new')} />
        ) : undefined
      }
    >
      <DataTable<QuotationParam>
        columns={
          skeleton
            ? skeletonColumns(columns, (row) => t('erp.list.loadingRow', { row }), update.can)
            : columns
        }
        data={skeleton ? skeletonRows<QuotationParam>(SKELETON_ROW_COUNT) : list.rows}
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
        emptyMessage={t('quotationParams.empty')}
        search={
          <ListSearch
            value={list.q}
            onSearch={list.setSearch}
            label={t('quotationParams.searchLabel')}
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
                label={t('quotationParams.fields.inputMode')}
                value={list.filters.inputMode ?? ''}
                options={INPUT_MODES.map((mode) => ({
                  value: mode,
                  label: t(`quotationParams.inputModes.${mode}`),
                }))}
                onChange={(value) => list.setFilter('inputMode', value)}
              />
            </FilterRow>
          ) : undefined
        }
      />
      <Outlet />
    </ListPage>
  );
}
