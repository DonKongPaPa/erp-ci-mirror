import { ApiClientError, resolveListState } from '@nocobase/app-client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, type ReactElement } from 'react';

import { DataTable } from '#components/data-table';
import { StatusBadge } from '#components/status-badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '#components/ui/tabs';
import { useApprovedCorrections } from './correction-data.js';

import {
  correctionFieldLabel,
  type Correction,
  type CorrectionDetail,
  type CorrectionFieldSpec,
  formatCorrectionTime,
  reasonSummary,
} from './correction-shared.js';

/** 单号旁的「更」：悬停看原因摘要与审批单号，不展示申请人身份以外的内容。 */
export function CorrectionBadge({
  items,
}: {
  readonly items: readonly Correction[];
}): ReactElement | null {
  const { t } = useTranslation();
  const first = items[0];
  if (!first) return null;
  const hover = [
    reasonSummary(first.reason),
    first.approvalId
      ? `${t('documentCorrections.fields.approvalId')}: ${first.approvalId}`
      : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <StatusBadge
      size='sm'
      tone='info'
      data-testid='correction-badge'
      title={hover}
      aria-label={`${t('documentCorrections.badge')}: ${hover}`}
    >
      {t('documentCorrections.badge')}
    </StatusBadge>
  );
}

/**
 * 明细：字段显示中文标签（调用方给了字段清单时），写了改前改后的照值显示；
 * 被白名单裁掉的只回「已修改」。拿不到清单时仍回落内部键，不凭空猜标签。
 */
export function CorrectionDetailList({
  details,
  fields,
}: {
  readonly details: readonly CorrectionDetail[];
  readonly fields?: readonly CorrectionFieldSpec[];
}): ReactElement {
  const { t } = useTranslation();
  if (details.length === 0)
    return <span className='text-muted-foreground'>—</span>;
  return (
    <ul data-testid='correction-details' className='flex min-w-0 flex-col gap-1'>
      {details.map((entry) => {
        const hasBefore = Object.hasOwn(entry, 'before');
        const hasAfter = Object.hasOwn(entry, 'after');
        return (
          <li key={`${entry.field}:${entry.before ?? ''}:${entry.after ?? ''}`} className='wrap-anywhere'>
            <span className='font-medium'>
              {correctionFieldLabel(entry.field, fields)}
            </span>
            {hasBefore || hasAfter ? (
              <span>
                {': '}
                {hasBefore ? entry.before ?? '—' : '—'}
                {' → '}
                {hasAfter ? entry.after ?? '—' : '—'}
              </span>
            ) : (
              <span>{`: ${t('documentCorrections.changed')}`}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** 「更正记录」页签：按单实时取已通过的更正，403 / 404 一句说明，不画记录。 */
export function CorrectionRecordsTab({
  list,
  items,
  path,
  fields,
}: {
  readonly list: ReturnType<typeof useApprovedCorrections>['list'];
  readonly items: readonly Correction[];
  readonly path: string;
  readonly fields?: readonly CorrectionFieldSpec[];
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const status = list.error instanceof ApiClientError ? list.error.status : undefined;
  const columns = useMemo<ColumnDef<Correction>[]>(
    () => [
      {
        id: 'createdAt',
        header: t('documentCorrections.fields.createdAt'),
        cell: ({ row }) => formatCorrectionTime(row.original.createdAt, locale),
      },
      {
        id: 'applicant',
        header: t('documentCorrections.fields.applicant'),
        cell: ({ row }) => (
          <span data-testid='correction-applicant' className='flex min-w-0 flex-col'>
            <span className='font-medium wrap-anywhere'>
              {row.original.applicant.name}
            </span>
            <span className='text-muted-foreground wrap-anywhere'>
              {row.original.applicant.userId}
            </span>
          </span>
        ),
      },
      {
        id: 'reason',
        header: t('documentCorrections.fields.reason'),
        cell: ({ row }) =>
          reasonSummary(row.original.reason).length === row.original.reason.length ? (
            <span className='wrap-anywhere'>{row.original.reason}</span>
          ) : (
            <span className='wrap-anywhere' title={row.original.reason}>
              {reasonSummary(row.original.reason)}
            </span>
          ),
      },
      {
        id: 'details',
        header: t('documentCorrections.fields.details'),
        cell: ({ row }) => (
          <CorrectionDetailList details={row.original.details} fields={fields} />
        ),
      },
    ],
    [t, locale, fields],
  );
  const listState = resolveListState(
    {
      data: list.data,
      error: list.error,
      isPending: list.loading && list.data === undefined,
    },
    items.length,
    false,
  );

  return (
    <Tabs defaultValue='corrections' data-testid='correction-records'>
      <TabsList variant='line'>
        <TabsTrigger value='corrections' className='px-3'>
          {t('documentCorrections.records.tab')}
        </TabsTrigger>
      </TabsList>
      <TabsContent value='corrections'>
        {status === 403 || status === 404 ? (
          <p role='alert' className='text-sm text-muted-foreground'>
            {t(
              status === 403
                ? 'documentCorrections.errors.forbidden'
                : 'documentCorrections.errors.notFound',
            )}
          </p>
        ) : (
          <DataTable<Correction>
            columns={columns}
            data={items}
            getRowId={(row) => row.id}
            manualPagination
            rowCount={list.data?.total ?? 0}
            paginationState={{ pageIndex: 0, pageSize: 100 }}
            onPaginationChange={() => undefined}
            pageSizeOptions={[100]}
            showSelectedCount={false}
            loading={list.loading}
            loadingIdentity={path}
            listState={listState}
            onRetry={list.reload}
            emptyMessage={t('documentCorrections.records.empty')}
          />
        )}
      </TabsContent>
    </Tabs>
  );
}
