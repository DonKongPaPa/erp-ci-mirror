import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { InfoIcon, PackageIcon } from 'lucide-react';
import { useMemo, useState, type ReactElement, type ReactNode } from 'react';

import { DataTable } from '#components/data-table';
import { RowActions } from '#components/row-actions';
import { Badge } from '#components/ui/badge';
import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '#components/ui/empty';

import {
  batchVerdictKey,
  formatMoney,
  formatPercent,
  suggestionKey,
  type BatchRow,
  type BatchVerdict,
  type BomLine,
  type SupplierComparison,
  type Suggestion,
} from './price-compare-model.js';

/**
 * R-015 比价打样页的展示件：桌面比价表 / 手机高密度卡片 / 批次明细对话框。
 *
 * 数字与口径都在 `price-compare-model.ts`；这里只决定「看什么、怎么排」。
 * 价格、质量、交期不合成一个分数，建议列是样例标签，规则等客户给权重。
 */

const DASH = <span className='text-muted-foreground'>—</span>;

export function SuggestionBadge({
  suggestion,
}: {
  readonly suggestion: Suggestion;
}): ReactElement {
  const { t } = useTranslation();
  const variant =
    suggestion === 'choose'
      ? 'default'
      : suggestion === 'backup'
        ? 'secondary'
        : 'outline';
  return (
    <Badge variant={variant} className='shrink-0'>
      {t(suggestionKey(suggestion))}
    </Badge>
  );
}

function NewSupplierBadge(): ReactElement {
  const { t } = useTranslation();
  return (
    <Badge data-testid='new-supplier-badge' className='shrink-0 gap-1'>
      {t('devTools.designSamples.priceCompare.newSupplier')}
    </Badge>
  );
}

function VerdictBadge({
  verdict,
}: {
  readonly verdict: BatchVerdict;
}): ReactElement {
  const { t } = useTranslation();
  const variant =
    verdict === 'qualified'
      ? 'secondary'
      : verdict === 'concession'
        ? 'outline'
        : 'destructive';
  return (
    <Badge variant={variant} className='shrink-0'>
      {t(batchVerdictKey(verdict))}
    </Badge>
  );
}

function deviationLabel(
  t: ReturnType<typeof useTranslation>['t'],
  days: number,
): string {
  if (days === 0)
    return t('devTools.designSamples.priceCompare.deviationOnTime');
  if (days < 0) {
    return t('devTools.designSamples.priceCompare.deviationEarly', {
      days: Math.abs(days),
    });
  }
  return t('devTools.designSamples.priceCompare.deviationLate', { days });
}

function CardField({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string;
}): ReactElement | null {
  if (!value) return null;
  return (
    <div className='flex min-w-0 items-baseline justify-between gap-1'>
      <dt className='shrink-0 text-xs leading-4 text-muted-foreground'>
        {label}
      </dt>
      <dd title={value} className='min-w-0 truncate text-sm leading-5'>
        {value}
      </dd>
    </div>
  );
}

function SupplierCard({
  row,
  actions,
  onOpenBatches,
}: {
  readonly row: SupplierComparison;
  readonly actions: ReactNode;
  readonly onOpenBatches: (row: SupplierComparison) => void;
}): ReactElement {
  const { t } = useTranslation();
  const quote = row.currentQuote;
  return (
    <article
      data-testid={`supplier-card-${row.id}`}
      data-slot='dense-card'
      className='rounded-lg border border-border bg-card p-2.5'
    >
      <div className='flex min-w-0 items-start gap-1'>
        <div className='flex min-w-0 flex-1 flex-col gap-1'>
          <div className='flex min-h-[var(--card-action-target)] min-w-0 items-center gap-2'>
            <Button
              type='button'
              variant='ghost'
              size='sm'
              className='min-h-[var(--card-action-target)] min-w-0 justify-start px-0 text-left text-sm font-semibold hover:underline'
              onClick={() => onOpenBatches(row)}
            >
              <span className='truncate'>{row.name}</span>
            </Button>
            {row.isNew ? (
              <NewSupplierBadge />
            ) : (
              <SuggestionBadge suggestion={row.suggestion} />
            )}
          </div>
          <div className='flex min-w-0 items-baseline justify-between gap-2'>
            <span className='shrink-0 text-sm font-semibold tabular-nums'>
              {quote
                ? `¥ ${formatMoney(quote.price)}`
                : t('devTools.designSamples.priceCompare.noQuote')}
            </span>
            <span className='min-w-0 truncate text-xs text-muted-foreground'>
              {t('devTools.designSamples.priceCompare.cardPerformance', {
                pass: formatPercent(row.passRate),
                onTime: formatPercent(row.onTimeRate),
                batches: row.batchCount,
              })}
            </span>
          </div>
          <dl
            data-testid='supplier-card-grid'
            className='grid min-w-0 grid-cols-2 gap-x-3 gap-y-0.5'
          >
            <CardField
              label={t('devTools.designSamples.priceCompare.validUntil')}
              value={quote?.validUntil ?? ''}
            />
            <CardField
              label={t('devTools.designSamples.priceCompare.weightedAvg')}
              value={`¥ ${formatMoney(row.weightedAvgPrice)}`}
            />
          </dl>
        </div>
        <div className='-mt-1 flex min-h-[var(--card-action-target)] min-w-[var(--card-action-target)] shrink-0 items-center justify-end [&_button]:min-h-[var(--card-action-target)] [&_button]:min-w-[var(--card-action-target)]'>
          {actions}
        </div>
      </div>
    </article>
  );
}

export interface SupplierTableProps {
  readonly rows: readonly SupplierComparison[];
  readonly selectedId: string | null;
  readonly emptyMessage: string;
  readonly onSelect: (row: SupplierComparison) => void;
  readonly onOpenBatches: (row: SupplierComparison) => void;
}

export function SupplierTable({
  rows,
  selectedId,
  emptyMessage,
  onSelect,
  onOpenBatches,
}: SupplierTableProps): ReactElement {
  const { t } = useTranslation();
  const columns = useMemo<ColumnDef<SupplierComparison>[]>(() => {
    const defs: ColumnDef<SupplierComparison>[] = [
      {
        id: 'supplier',
        header: t('devTools.designSamples.priceCompare.supplier'),
        enableSorting: false,
        cell: ({ row }) => (
          <div className='flex min-w-0 flex-col gap-0.5'>
            <Button
              type='button'
              variant='ghost'
              size='sm'
              className='h-auto min-h-8 min-w-0 justify-start px-0 py-0 text-left font-medium hover:underline'
              onClick={() => onOpenBatches(row.original)}
            >
              <span className='truncate'>{row.original.name}</span>
            </Button>
            <span className='font-mono text-xs text-muted-foreground'>
              {row.original.code}
            </span>
            {row.original.isNew ? <NewSupplierBadge /> : null}
          </div>
        ),
      },
      {
        id: 'currentQuote',
        header: t('devTools.designSamples.priceCompare.currentQuote'),
        enableSorting: false,
        cell: ({ row }) =>
          row.original.currentQuote ? (
            <div className='flex flex-col gap-0.5 tabular-nums'>
              <span className='font-medium'>
                ¥ {formatMoney(row.original.currentQuote.price)}
              </span>
              <span className='text-xs text-muted-foreground'>
                {t('devTools.designSamples.priceCompare.validUntilValue', {
                  date: row.original.currentQuote.validUntil,
                })}
              </span>
            </div>
          ) : (
            DASH
          ),
      },
      {
        id: 'weightedAvgPrice',
        header: t('devTools.designSamples.priceCompare.weightedAvg'),
        enableSorting: false,
        cell: ({ row }) => (
          <span className='block text-right tabular-nums'>
            ¥ {formatMoney(row.original.weightedAvgPrice)}
          </span>
        ),
      },
      {
        id: 'batchPerformance',
        header: t('devTools.designSamples.priceCompare.batchPerformance'),
        enableSorting: false,
        cell: ({ row }) => (
          <div
            data-testid={`batch-performance-${row.original.id}`}
            className='flex flex-col gap-0.5 text-xs tabular-nums'
          >
            <span>
              {t('devTools.designSamples.priceCompare.passRateValue', {
                rate: formatPercent(row.original.passRate),
              })}
            </span>
            <span>
              {t('devTools.designSamples.priceCompare.onTimeRateValue', {
                rate: formatPercent(row.original.onTimeRate),
              })}
            </span>
            <span className='text-muted-foreground'>
              {t('devTools.designSamples.priceCompare.batchCountValue', {
                count: row.original.batchCount,
              })}
            </span>
          </div>
        ),
      },
      {
        id: 'latestArrivalDate',
        header: t('devTools.designSamples.priceCompare.latestArrival'),
        enableSorting: false,
        cell: ({ row }) => (
          <span className='tabular-nums'>
            {row.original.latestArrivalDate || DASH}
          </span>
        ),
      },
      {
        id: 'suggestion',
        header: t('devTools.designSamples.priceCompare.suggestionLabel'),
        enableSorting: false,
        cell: ({ row }) => (
          <SuggestionBadge suggestion={row.original.suggestion} />
        ),
      },
      {
        id: 'actions',
        header: () => (
          <span className='sr-only'>{t('erp.fields.actions')}</span>
        ),
        enableSorting: false,
        cell: ({ row }) => (
          <RowActions
            label={t('devTools.designSamples.actionsFor', {
              name: row.original.name,
            })}
            actions={[
              {
                key: 'batches',
                label: t('devTools.designSamples.priceCompare.batchDetails'),
                onClick: () => onOpenBatches(row.original),
              },
              {
                key: 'select',
                label:
                  selectedId === row.original.id
                    ? t('devTools.designSamples.priceCompare.selectedThis')
                    : t('devTools.designSamples.priceCompare.selectThis'),
                disabled: selectedId === row.original.id,
                onClick: () => onSelect(row.original),
              },
            ]}
          />
        ),
      },
    ];
    return defs;
  }, [onOpenBatches, onSelect, selectedId, t]);

  return (
    <DataTable<SupplierComparison>
      columns={columns}
      data={rows}
      getRowId={(row) => row.id}
      pagination={false}
      emptyMessage={emptyMessage}
      renderCard={(row, card) => (
        <SupplierCard
          row={row.original}
          actions={card.actions}
          onOpenBatches={onOpenBatches}
        />
      )}
      getColumnLabel={(column) => {
        const labels: Record<string, string> = {
          supplier: t('devTools.designSamples.priceCompare.supplier'),
          currentQuote: t('devTools.designSamples.priceCompare.currentQuote'),
          weightedAvgPrice: t(
            'devTools.designSamples.priceCompare.weightedAvg',
          ),
          batchPerformance: t(
            'devTools.designSamples.priceCompare.batchPerformance',
          ),
          latestArrivalDate: t(
            'devTools.designSamples.priceCompare.latestArrival',
          ),
          suggestion: t('devTools.designSamples.priceCompare.suggestionLabel'),
        };
        return labels[column.id] ?? column.id;
      }}
    />
  );
}

export function ItemEmpty({
  title,
  description,
}: {
  readonly title: string;
  readonly description: string;
}): ReactElement {
  return (
    <div className='rounded-lg border border-border bg-card p-2'>
      <Empty className='min-h-24 flex-row gap-2 border-0 p-3'>
        <EmptyMedia variant='icon'>
          <PackageIcon aria-hidden='true' className='size-4' />
        </EmptyMedia>
        <EmptyHeader className='max-w-none items-start text-left'>
          <EmptyTitle>{title}</EmptyTitle>
          <EmptyDescription>{description}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  );
}

export interface BatchDetail {
  readonly line: BomLine;
  readonly supplier: SupplierComparison;
}

function BatchCard({ row }: { readonly row: BatchRow }): ReactElement {
  const { t } = useTranslation();
  return (
    <article
      data-testid={`batch-card-${row.id}`}
      className='rounded-lg border border-border bg-card p-2.5'
    >
      <div className='flex min-w-0 items-center justify-between gap-2'>
        <span className='truncate font-mono text-xs'>{row.batchNo}</span>
        <VerdictBadge verdict={row.verdict} />
      </div>
      <dl className='mt-1 grid min-w-0 grid-cols-2 gap-x-3 gap-y-0.5'>
        <CardField
          label={t('devTools.designSamples.priceCompare.batchDate')}
          value={row.date}
        />
        <CardField
          label={t('devTools.designSamples.priceCompare.batchOrderNo')}
          value={row.orderNo}
        />
        <CardField
          label={t('devTools.designSamples.priceCompare.batchQty')}
          value={row.qty}
        />
        <CardField
          label={t('devTools.designSamples.priceCompare.batchUnitPrice')}
          value={`¥ ${formatMoney(row.unitPrice)}`}
        />
        <CardField
          label={t('devTools.designSamples.priceCompare.batchDeviation')}
          value={deviationLabel(t, row.deviationDays)}
        />
        <CardField
          label={t('devTools.designSamples.priceCompare.batchSourceDoc')}
          value={row.sourceDocNo}
        />
      </dl>
    </article>
  );
}

export function BatchDetailDialog({
  detail,
  onClose,
}: {
  readonly detail: BatchDetail | null;
  readonly onClose: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const [note, setNote] = useState('');
  const rows = detail?.supplier.batches ?? [];
  const columns = useMemo<ColumnDef<BatchRow>[]>(() => {
    const defs: ColumnDef<BatchRow>[] = [
      {
        id: 'date',
        header: t('devTools.designSamples.priceCompare.batchDate'),
        cell: ({ row }) => (
          <span className='whitespace-nowrap tabular-nums'>
            {row.original.date}
          </span>
        ),
      },
      {
        id: 'batchNo',
        header: t('devTools.designSamples.priceCompare.batchNo'),
        cell: ({ row }) => (
          <span className='whitespace-nowrap font-mono text-xs'>
            {row.original.batchNo}
          </span>
        ),
      },
      {
        id: 'orderNo',
        header: t('devTools.designSamples.priceCompare.batchOrderNo'),
        cell: ({ row }) => (
          <span className='whitespace-nowrap font-mono text-xs'>
            {row.original.orderNo}
          </span>
        ),
      },
      {
        id: 'qty',
        header: t('devTools.designSamples.priceCompare.batchQty'),
        cell: ({ row }) => (
          <span className='block text-right tabular-nums'>
            {row.original.qty}
          </span>
        ),
      },
      {
        id: 'unitPrice',
        header: t('devTools.designSamples.priceCompare.batchUnitPrice'),
        cell: ({ row }) => (
          <span className='block text-right tabular-nums'>
            ¥ {formatMoney(row.original.unitPrice)}
          </span>
        ),
      },
      {
        id: 'verdict',
        header: t('devTools.designSamples.priceCompare.batchVerdictLabel'),
        cell: ({ row }) => <VerdictBadge verdict={row.original.verdict} />,
      },
      {
        id: 'deviation',
        header: t('devTools.designSamples.priceCompare.batchDeviation'),
        cell: ({ row }) => (
          <span className='whitespace-nowrap tabular-nums'>
            {deviationLabel(t, row.original.deviationDays)}
          </span>
        ),
      },
      {
        id: 'sourceDoc',
        header: t('devTools.designSamples.priceCompare.batchSourceDoc'),
        cell: ({ row }) => (
          <Button
            type='button'
            variant='link'
            className='h-auto justify-start p-0 text-sm underline underline-offset-4'
            aria-label={t(
              'devTools.designSamples.priceCompare.sourceDocAction',
              { no: row.original.sourceDocNo },
            )}
            onClick={() =>
              setNote(t('devTools.designSamples.priceCompare.sourceDocDemo'))
            }
          >
            {row.original.sourceDocNo}
          </Button>
        ),
      },
    ];
    return defs;
  }, [t]);

  return (
    <Dialog
      open={detail !== null}
      onOpenChange={(open) => {
        if (!open) {
          setNote('');
          onClose();
        }
      }}
    >
      <DialogContent
        data-testid='batch-dialog'
        showCloseButton={false}
        className='flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-2xl'
      >
        <DialogHeader className='shrink-0'>
          <DialogTitle>
            {detail
              ? t('devTools.designSamples.priceCompare.batchTitle', {
                  name: detail.supplier.name,
                })
              : ''}
          </DialogTitle>
          <DialogDescription>
            {t('devTools.designSamples.priceCompare.batchDescription')}
          </DialogDescription>
        </DialogHeader>
        <div className='-mx-4 min-h-0 flex-1 overflow-y-auto px-4 sm:-mx-6 sm:px-6'>
          <DataTable<BatchRow>
            columns={columns}
            data={rows}
            getRowId={(row) => row.id}
            pagination={false}
            renderCard={(row) => <BatchCard row={row.original} />}
          />
          {note ? (
            <p
              data-testid='source-doc-note'
              className='flex items-center gap-1 pb-2 text-xs text-muted-foreground'
            >
              <InfoIcon aria-hidden='true' className='size-3.5' />
              {note}
            </p>
          ) : null}
        </div>
        <DialogFooter className='shrink-0'>
          <Button type='button' variant='outline' onClick={onClose}>
            {t('devTools.designSamples.priceCompare.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
