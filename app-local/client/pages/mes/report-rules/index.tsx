import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, type ReactElement } from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { DataTable } from '#components/data-table';
import { ListPage } from '#components/erp/list-page';
import {
  SKELETON_ROW_COUNT,
  skeletonColumns,
  skeletonRows,
} from '#components/erp/list-skeleton';
import { useEntityList } from '#components/erp/list-state';
import { RowActions } from '#components/row-actions';
import { Skeleton } from '#components/ui/skeleton';

import type { RuleRow } from '../client.js';
import {
  MES_ENDPOINTS,
  MES_PATHS,
  MES_RESOURCE,
  MES_RULE_OPTIONS,
} from '../page-id.js';

/** 报工规则只有四个固定键；页面不新建、不删除，只按 code 改 value。 */
export default function MesReportRulesPage(): ReactElement {
  const { t } = useTranslation();
  const location = useLocation();
  const view = useCan({ resource: MES_RESOURCE, action: 'view' });
  const maintain = useCan({ resource: MES_RESOURCE, action: 'maintain' });
  const list = useEntityList<RuleRow>({
    path: MES_ENDPOINTS.reportRules,
    searchable: false,
    enabled: view.can,
    pending: view.isPending,
  });

  const columns = useMemo<ColumnDef<RuleRow>[]>(() => {
    const actions: ColumnDef<RuleRow> = {
      id: 'actions',
      header: () => <span className='sr-only'>{t('erp.fields.actions')}</span>,
      cell: ({ row }) => (
        <RowActions
          label={t('erp.fields.actionsFor', { name: row.original.code })}
          actions={[
            maintain.can
              ? {
                  key: 'edit',
                  label: t('erp.actions.edit'),
                  render: (
                    <Link
                      to={{
                        pathname: `${MES_PATHS.reportRules}/${encodeURIComponent(row.original.code)}/edit`,
                        search: location.search,
                      }}
                      state={{ rule: row.original }}
                    />
                  ),
                }
              : null,
          ]}
        />
      ),
    };
    return [
      {
        id: 'code',
        header: t('erp.fields.code'),
        cell: ({ row }) => (
          <span className='font-medium tabular-nums'>{row.original.code}</span>
        ),
      },
      {
        id: 'value',
        header: t('mesSettings.fields.value'),
        cell: ({ row }) => {
          const code = row.original.code;
          const option = MES_RULE_OPTIONS[code]?.find(
            (item) => item.value === row.original.value,
          );
          return option ? t(option.labelKey) : row.original.value;
        },
      },
      ...(maintain.can ? [actions] : []),
    ];
  }, [t, location.search, maintain.can]);

  const skeleton = list.skeleton;
  return (
    <ListPage
      title={t('mesSettings.reportRules.title')}
      description={t('mesSettings.reportRules.description')}
    >
      <DataTable<RuleRow>
        columns={
          skeleton
            ? skeletonColumns(
                columns,
                (row) => t('erp.list.loadingRow', { row }),
                maintain.can,
              )
            : columns
        }
        data={skeleton ? skeletonRows<RuleRow>(SKELETON_ROW_COUNT) : list.rows}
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
        filtered={list.filtered}
        pagination={!skeleton}
        showSelectedCount={false}
        emptyMessage={t('mesSettings.reportRules.empty')}
        renderCard={
          skeleton
            ? () => (
                <div className='flex flex-col gap-3 rounded-lg border border-border bg-card p-4'>
                  <Skeleton className='h-5 w-2/5' />
                </div>
              )
            : (row, card) => (
                <article className='flex items-start justify-between gap-2 rounded-lg border border-border bg-card p-4 text-sm'>
                  <span className='font-medium tabular-nums'>
                    {row.original.code}
                  </span>
                  {card.actions}
                </article>
              )
        }
      />
      <Outlet />
    </ListPage>
  );
}
