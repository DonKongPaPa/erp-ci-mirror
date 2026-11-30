import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, type ReactElement } from 'react';

import { DataTable } from '#components/data-table';
import { DateField } from '#components/erp/date-field';
import {
  FilterRow,
  ListPage,
  ResultCount,
} from '#components/erp/list-page';
import {
  SKELETON_ROW_COUNT,
  skeletonColumns,
  skeletonRows,
} from '#components/erp/list-skeleton';
import { useEntityList } from '#components/erp/list-state';

import type { ContactReportRow } from './client.js';
import { formatDateTime } from '../stock/format.js';

const DASH = <span className='text-muted-foreground'>—</span>;

/** 复刻补齐第 3 条：客户联系记录报表（十列：客户、分组、级别、两个姓名、时间、方式、联系人、内容）。 */
export default function ContactRecordReportsPage(): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const list = useEntityList<ContactReportRow>({
    path: 'customer-contact-records/report',
    filterKeys: ['from', 'to'],
    searchable: false,
  });

  const columns = useMemo<ColumnDef<ContactReportRow>[]>(() => [
    { id: 'customerCode', header: t('contactRecords.fields.customerCode'), cell: ({ row }) => row.original.customerCode },
    { id: 'customerName', header: t('contactRecords.fields.customerName'), cell: ({ row }) => row.original.customerName },
    { id: 'groupCode', header: t('contactRecords.fields.groupCode'), cell: ({ row }) => row.original.groupCode ?? DASH },
    { id: 'levelCode', header: t('contactRecords.fields.levelCode'), cell: ({ row }) => row.original.levelCode ?? DASH },
    { id: 'salespersonName', header: t('contactRecords.fields.salesperson'), cell: ({ row }) => row.original.salespersonName ?? DASH },
    { id: 'addUserName', header: t('contactRecords.fields.addUser'), cell: ({ row }) => row.original.addUserName ?? DASH },
    { id: 'contactAt', header: t('contactRecords.fields.contactAt'), cell: ({ row }) => formatDateTime(row.original.contactAt, locale) },
    { id: 'methodCode', header: t('contactRecords.fields.methodCode'), cell: ({ row }) => row.original.methodCode ?? DASH },
    { id: 'contactPerson', header: t('contactRecords.fields.contactPerson'), cell: ({ row }) => row.original.contactPerson ?? DASH },
    { id: 'content', header: t('contactRecords.fields.content'), cell: ({ row }) => row.original.content },
  ], [t, locale]);

  const skeleton = list.skeleton;
  return (
    <ListPage title={t('contactRecords.report.title')} description={t('contactRecords.report.description')}>
      <FilterRow>
        <div className='flex w-44 flex-col gap-1.5'>
          <span className='text-sm font-medium'>{t('contactRecords.report.from')}</span>
          <DateField
            ariaLabel={t('contactRecords.report.from')}
            value={list.filters.from ?? ''}
            onChange={(value) => list.setFilter('from', value)}
          />
        </div>
        <div className='flex w-44 flex-col gap-1.5'>
          <span className='text-sm font-medium'>{t('contactRecords.report.to')}</span>
          <DateField
            ariaLabel={t('contactRecords.report.to')}
            value={list.filters.to ?? ''}
            onChange={(value) => list.setFilter('to', value)}
          />
        </div>
      </FilterRow>
      <DataTable<ContactReportRow>
        columns={
          skeleton
            ? skeletonColumns(columns, (row) => t('erp.list.loadingRow', { row }), false)
            : columns
        }
        data={skeleton ? skeletonRows<ContactReportRow>(SKELETON_ROW_COUNT) : list.rows}
        getRowId={(row, index) => (skeleton ? `skeleton-${index}` : `${row.customerCode}-${row.contactAt}`)}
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
        emptyMessage={t('contactRecords.report.empty')}
        summary={<ResultCount count={list.total} />}
      />
    </ListPage>
  );
}
