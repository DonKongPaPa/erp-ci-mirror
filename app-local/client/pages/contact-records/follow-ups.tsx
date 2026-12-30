import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, type ReactElement } from 'react';
import { Link, useSearchParams } from 'react-router';

import { DataTable } from '#components/data-table';
import { ListPage, ResultCount } from '#components/erp/list-page';
import {
  SKELETON_ROW_COUNT,
  skeletonColumns,
  skeletonRows,
} from '#components/erp/list-skeleton';
import { useEntityList } from '#components/erp/list-state';
import { Tabs, TabsList, TabsTrigger } from '#components/ui/tabs';

import type { FollowUpRow } from './client.js';
import { formatDateTime } from '../stock/format.js';

const DASH = <span className='text-muted-foreground'>—</span>;

/** 复刻补齐第 3 条：今日拟跟进（客户 nextContactDate）与今日已跟进（联系记录）。 */
export default function FollowUpsPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const [params, setParams] = useSearchParams();
  const type = params.get('type') === 'done' ? 'done' : 'planned';
  const list = useEntityList<FollowUpRow>({
    path: 'customers/follow-ups',
    fixed: { type },
    searchable: false,
  });

  const columns = useMemo<ColumnDef<FollowUpRow>[]>(() => [
    {
      id: 'customer',
      header: t('contactRecords.fields.customer'),
      cell: ({ row }) => (
        <Link to={`/customers/${encodeURIComponent(row.original.customer.id)}`}>
          {row.original.customer.code} {row.original.customer.name}
        </Link>
      ),
    },
    {
      id: 'when',
      header: type === 'planned'
        ? t('contactRecords.fields.nextContactDate')
        : t('contactRecords.fields.contactAt'),
      cell: ({ row }) => {
        const value = type === 'planned' ? row.original.nextContactDate : row.original.contactAt;
        return value === null ? DASH : formatDateTime(value, locale);
      },
    },
    { id: 'content', header: t('contactRecords.fields.content'), cell: ({ row }) => row.original.content ?? DASH },
  ], [t, locale, type]);

  const skeleton = list.skeleton;
  return (
    <ListPage title={t('contactRecords.followUps.title')} description={t('contactRecords.followUps.description')}>
      <Tabs
        value={type}
        onValueChange={(next) =>
          setParams((old) => {
            const updated = new URLSearchParams(old);
            updated.set('type', next === 'done' ? 'done' : 'planned');
            updated.delete('page');
            return updated;
          }, { replace: true })
        }
      >
        <TabsList variant='line' aria-label={t('contactRecords.followUps.title')}>
          <TabsTrigger value='planned'>{t('contactRecords.followUps.planned')}</TabsTrigger>
          <TabsTrigger value='done'>{t('contactRecords.followUps.done')}</TabsTrigger>
        </TabsList>
      </Tabs>
      <DataTable<FollowUpRow>
        rowLink={(row) => (skeleton ? undefined : `/customers/${encodeURIComponent(row.original.customer.id)}`)}
        columns={
          skeleton
            ? skeletonColumns(columns, (row) => t('erp.list.loadingRow', { row }), false)
            : columns
        }
        data={skeleton ? skeletonRows<FollowUpRow>(SKELETON_ROW_COUNT) : list.rows}
        getRowId={(row, index) => (skeleton ? `skeleton-${index}` : row.customer.id)}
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
        onClearFilters={undefined}
        filtered={false}
        pagination={!skeleton}
        showSelectedCount={false}
        emptyMessage={t('contactRecords.followUps.empty')}
        summary={<ResultCount count={list.total} />}
      />
    </ListPage>
  );
}
