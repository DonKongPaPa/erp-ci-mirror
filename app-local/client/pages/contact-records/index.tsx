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

import type { ContactRecordRow } from './client.js';
import { formatDateTime } from '../stock/format.js';

const DASH = <span className='text-muted-foreground'>—</span>;

/** 复刻补齐第 3 条：今日 / 本月联系记录（同一端点，range 写进地址栏）。 */
export default function ContactRecordsPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const [params, setParams] = useSearchParams();
  const range = params.get('range') === 'month' ? 'month' : 'today';
  const list = useEntityList<ContactRecordRow>({
    path: 'customer-contact-records',
    fixed: { range },
    filterKeys: ['customerId'],
    searchable: false,
  });

  const columns = useMemo<ColumnDef<ContactRecordRow>[]>(() => [
    {
      id: 'customer',
      header: t('contactRecords.fields.customer'),
      cell: ({ row }) => (
        <Link to={`/customers/${encodeURIComponent(row.original.customerId)}`}>
          {row.original.customer.code} {row.original.customer.name}
        </Link>
      ),
    },
    {
      id: 'contactAt',
      header: t('contactRecords.fields.contactAt'),
      cell: ({ row }) => formatDateTime(row.original.contactAt, locale),
    },
    {
      id: 'methodCode',
      header: t('contactRecords.fields.methodCode'),
      cell: ({ row }) => row.original.methodCode ?? DASH,
    },
    {
      id: 'contactPerson',
      header: t('contactRecords.fields.contactPerson'),
      cell: ({ row }) => row.original.contactPerson ?? DASH,
    },
    { id: 'content', header: t('contactRecords.fields.content'), cell: ({ row }) => row.original.content },
    {
      id: 'addUserName',
      header: t('contactRecords.fields.addUser'),
      cell: ({ row }) => row.original.addUserName ?? DASH,
    },
  ], [t, locale]);

  const skeleton = list.skeleton;
  return (
    <ListPage title={t('contactRecords.title')} description={t('contactRecords.description')}>
      <Tabs
        value={range}
        onValueChange={(next) =>
          setParams((old) => {
            const updated = new URLSearchParams(old);
            updated.set('range', next === 'month' ? 'month' : 'today');
            updated.delete('page');
            return updated;
          }, { replace: true })
        }
      >
        <TabsList variant='line' aria-label={t('contactRecords.title')}>
          <TabsTrigger value='today'>{t('contactRecords.tabs.today')}</TabsTrigger>
          <TabsTrigger value='month'>{t('contactRecords.tabs.month')}</TabsTrigger>
        </TabsList>
      </Tabs>
      <DataTable<ContactRecordRow>
        rowLink={(row) => (skeleton ? undefined : `/customers/${encodeURIComponent(row.original.customerId)}`)}
        columns={
          skeleton
            ? skeletonColumns(columns, (row) => t('erp.list.loadingRow', { row }), false)
            : columns
        }
        data={skeleton ? skeletonRows<ContactRecordRow>(SKELETON_ROW_COUNT) : list.rows}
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
        onClearFilters={undefined}
        filtered={false}
        pagination={!skeleton}
        showSelectedCount={false}
        emptyMessage={t('contactRecords.empty')}
        summary={<ResultCount count={list.total} />}
      />
    </ListPage>
  );
}
