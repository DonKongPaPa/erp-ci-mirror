import { ApiClientError, resolveListState } from '@nocobase/app-client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { useMemo, type ReactElement } from 'react';

import { DataTable } from '#components/data-table';
import { StatusBadge } from '#components/status-badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '#components/ui/tabs';
import { useApprovedCorrections } from './correction-data.js';
import { CorrectionWithdrawButton } from './correction-withdraw.js';

import {
  correctionApplicant,
  correctionApplied,
  correctionDetailsOf,
  correctionFieldLabel,
  type Correction,
  type CorrectionDetails,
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
    correctionApplied(first)
      ? t('documentCorrections.records.applied')
      : t('documentCorrections.records.recordOnly'),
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
  readonly details: CorrectionDetails;
  readonly fields?: readonly CorrectionFieldSpec[];
}): ReactElement {
  const { t } = useTranslation();
  const entries = correctionDetailsOf(details);
  if (entries.length === 0)
    return <span className='text-muted-foreground'>—</span>;
  return (
    <ul data-testid='correction-details' className='flex min-w-0 flex-col gap-1'>
      {entries.map((entry) => {
        const hasBefore = Object.hasOwn(entry, 'before');
        const hasAfter = Object.hasOwn(entry, 'after');
        return (
          <li key={`${entry.field}:${entry.before ?? ''}:${entry.after ?? ''}`} className='wrap-anywhere'>
            <span className='font-medium'>
              {correctionFieldLabel(entry.field, fields, t)}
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

/** 行状态：已通过显示回写结果，当前用户的在途申请显示「申请中」并带撤回。 */
function CorrectionStatusCell({
  item,
  onWithdrawn,
}: {
  readonly item: Correction;
  readonly onWithdrawn: () => void;
}): ReactElement {
  const { t } = useTranslation();
  if (item.status === 'requested') {
    return (
      <span className='flex flex-wrap items-center gap-2'>
        <StatusBadge
          tone='info'
          size='sm'
          data-testid='correction-in-flight-status'
        >
          {t('documentCorrections.status.requested')}
        </StatusBadge>
        <CorrectionWithdrawButton correction={item} onWithdrawn={onWithdrawn} />
      </span>
    );
  }
  return (
    <StatusBadge
      tone={correctionApplied(item) ? 'success' : 'neutral'}
      size='sm'
      data-testid='correction-applied'
    >
      {t(
        correctionApplied(item)
          ? 'documentCorrections.records.applied'
          : 'documentCorrections.records.recordOnly',
      )}
    </StatusBadge>
  );
}

/** 「更正记录」页签：按单实时取已通过的更正与当前用户的在途申请，403 / 404 一句说明，不画记录。 */
export function CorrectionRecordsTab({
  list,
  items,
  inFlight = [],
  path,
  fields,
  onReload,
}: {
  readonly list: ReturnType<typeof useApprovedCorrections>['list'];
  readonly items: readonly Correction[];
  readonly inFlight?: readonly Correction[];
  readonly path: string;
  readonly fields?: readonly CorrectionFieldSpec[];
  readonly onReload?: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const status = list.error instanceof ApiClientError ? list.error.status : undefined;
  const reload = onReload ?? list.reload;
  const rows = useMemo(
    () =>
      [...inFlight, ...items].sort(
        (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
      ),
    [inFlight, items],
  );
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
              {correctionApplicant(row.original).name}
            </span>
            <span className='text-muted-foreground wrap-anywhere'>
              {correctionApplicant(row.original).userId}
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
      {
        id: 'status',
        header: t('documentCorrections.fields.status'),
        cell: ({ row }) => (
          <CorrectionStatusCell item={row.original} onWithdrawn={reload} />
        ),
      },
    ],
    [t, locale, fields, reload],
  );
  const listState = resolveListState(
    {
      data: list.data,
      error: list.error,
      isPending: list.loading && list.data === undefined,
    },
    rows.length,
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
            data={rows}
            getRowId={(row) => row.id}
            manualPagination
            rowCount={rows.length}
            paginationState={{ pageIndex: 0, pageSize: 100 }}
            onPaginationChange={() => undefined}
            pageSizeOptions={[100]}
            showSelectedCount={false}
            loading={list.loading}
            loadingIdentity={path}
            listState={listState}
            onRetry={reload}
            emptyMessage={t('documentCorrections.records.empty')}
            renderCard={(row) => {
              const item = row.original;
              return (
                <article
                  data-testid='correction-record-card'
                  className='flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-4 text-sm'
                >
                  <div className='flex min-w-0 flex-wrap items-start justify-between gap-2'>
                    <span className='min-w-0 text-muted-foreground'>
                      {formatCorrectionTime(item.createdAt, locale)}
                    </span>
                    <CorrectionStatusCell item={item} onWithdrawn={reload} />
                  </div>
                  <dl className='grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1'>
                    <dt className='text-muted-foreground'>
                      {t('documentCorrections.fields.applicant')}
                    </dt>
                    <dd className='flex min-w-0 flex-wrap gap-1'>
                      <span className='font-medium wrap-anywhere'>
                        {correctionApplicant(item).name}
                      </span>
                      <span className='text-muted-foreground wrap-anywhere'>
                        {correctionApplicant(item).userId}
                      </span>
                    </dd>
                    <dt className='text-muted-foreground'>
                      {t('documentCorrections.fields.reason')}
                    </dt>
                    <dd className='min-w-0 wrap-anywhere'>{item.reason}</dd>
                    <dt className='text-muted-foreground'>
                      {t('documentCorrections.fields.details')}
                    </dt>
                    <dd className='min-w-0'>
                      <CorrectionDetailList details={item.details} fields={fields} />
                    </dd>
                  </dl>
                </article>
              );
            }}
          />
        )}
      </TabsContent>
    </Tabs>
  );
}
