/**
 * R-101 的移动端高密度卡片。卡片只放「第一行记录名 + 状态、一行关键数字、两列字段」，
 * 其余字段在详情里；空值整格不渲染，不占位置。数字与行高见设计稿第 6 节。
 */
import { useTranslation } from '@nocobase/i18n/client';
import type { ReactElement, ReactNode } from 'react';

import { Badge } from '#components/ui/badge';
import { Button } from '#components/ui/button';

import {
  formatDecimal,
  highlightSegments,
  type HighlightSegment,
  type OrderRow,
  type OrderStatus,
  type StockRow,
} from './model.js';

const STATUS_VARIANT: Record<
  OrderStatus,
  'default' | 'secondary' | 'outline' | 'destructive'
> = {
  draft: 'outline',
  ordered: 'secondary',
  partial: 'default',
  received: 'secondary',
  cancelled: 'destructive',
};

/** 命中的片段加底色；不改变大小写。 */
export function Highlight({
  text,
  terms,
}: {
  readonly text: string;
  readonly terms: readonly string[];
}): ReactElement {
  const segments: readonly HighlightSegment[] = highlightSegments(text, terms);
  return (
    <>
      {segments.map((segment) =>
        segment.match ? (
          <mark
            key={segment.start}
            className='rounded-xs bg-primary/15 text-foreground'
          >
            {segment.text}
          </mark>
        ) : (
          <span key={segment.start}>{segment.text}</span>
        ),
      )}
    </>
  );
}

export function StatusBadge({
  status,
}: {
  readonly status: OrderStatus;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <Badge variant={STATUS_VARIANT[status]} className='shrink-0'>
      {t(`devTools.designSamples.status.${status}`)}
    </Badge>
  );
}

/** 一个字段：标签小字在左、值在右；空串返回 null，整格不占位。 */
function CardField({
  label,
  value,
  terms,
}: {
  readonly label: string;
  readonly value: string;
  readonly terms?: readonly string[];
}): ReactElement | null {
  if (!value) return null;
  return (
    <div className='flex min-w-0 items-baseline justify-between gap-1'>
      <dt className='shrink-0 text-xs leading-4 text-muted-foreground'>
        {label}
      </dt>
      <dd className='min-w-0 truncate text-sm leading-5'>
        {terms ? <Highlight text={value} terms={terms} /> : value}
      </dd>
    </div>
  );
}

function CardShell({
  testId,
  first,
  actions,
  keyRow,
  children,
}: {
  readonly testId: string;
  readonly first: ReactNode;
  readonly actions: ReactNode;
  readonly keyRow: ReactNode;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <article
      data-testid={testId}
      data-slot='dense-card'
      className='rounded-lg border border-border bg-card p-2.5'
    >
      <div className='flex min-w-0 items-start gap-1'>
        <div className='flex min-w-0 flex-1 flex-col gap-1'>
          <div className='flex min-h-[var(--card-action-target)] min-w-0 items-center gap-2'>
            {first}
          </div>
          <div className='flex min-w-0 items-baseline justify-between gap-2'>
            {keyRow}
          </div>
          <dl
            data-testid='dense-card-grid'
            className='grid min-w-0 grid-cols-2 gap-x-3 gap-y-0.5'
          >
            {children}
          </dl>
        </div>
        <div
          data-testid='dense-card-actions'
          className='-mt-1 flex min-h-[var(--card-action-target)] min-w-[var(--card-action-target)] shrink-0 items-center justify-end [&_button]:min-h-[var(--card-action-target)] [&_button]:min-w-[var(--card-action-target)]'
        >
          {actions}
        </div>
      </div>
    </article>
  );
}

export function OrderCard({
  row,
  terms,
  actions,
  onOpen,
}: {
  readonly row: OrderRow;
  readonly terms: readonly string[];
  readonly actions: ReactNode;
  readonly onOpen: (row: OrderRow) => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <CardShell
      testId={`order-card-${row.id}`}
      first={
        <>
          <Button
            type='button'
            variant='ghost'
            size='sm'
            className='min-h-[var(--card-action-target)] min-w-0 justify-start px-0 text-left font-mono text-sm font-semibold hover:underline'
            onClick={() => onOpen(row)}
          >
            <span className='truncate'>
              <Highlight text={row.orderNo} terms={terms} />
            </span>
          </Button>
          <StatusBadge status={row.status} />
        </>
      }
      actions={actions}
      keyRow={
        <>
          <span className='min-w-0 truncate text-xs text-muted-foreground'>
            {row.supplierName}
          </span>
          <span className='shrink-0 text-sm font-semibold tabular-nums'>
            ¥ {formatDecimal(row.amount, 2)}
          </span>
        </>
      }
    >
      <CardField
        label={t('devTools.designSamples.orderDate')}
        value={row.orderDate}
      />
      <CardField
        label={t('devTools.designSamples.latestDeliveryDate')}
        value={row.latestDeliveryDate}
      />
      <CardField
        label={t('devTools.designSamples.project')}
        value={row.projectLabel}
      />
      <CardField
        label={t('devTools.designSamples.handler')}
        value={row.handlerName}
      />
      {row.remark ? (
        <p className='col-span-2 truncate text-xs leading-4 text-muted-foreground'>
          <Highlight text={row.remark} terms={terms} />
        </p>
      ) : null}
    </CardShell>
  );
}

export function StockCard({
  row,
  terms,
  actions,
  onOpen,
}: {
  readonly row: StockRow;
  readonly terms: readonly string[];
  readonly actions: ReactNode;
  readonly onOpen: (row: StockRow) => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <CardShell
      testId={`stock-card-${row.id}`}
      first={
        <>
          <Button
            type='button'
            variant='ghost'
            size='sm'
            className='min-h-[var(--card-action-target)] min-w-0 justify-start px-0 text-left text-sm font-semibold hover:underline'
            onClick={() => onOpen(row)}
          >
            <span className='truncate'>
              <Highlight text={row.itemName} terms={terms} />
            </span>
          </Button>
          {row.batchNo ? (
            <Badge variant='outline' className='shrink-0'>
              {t('devTools.designSamples.batch')}
            </Badge>
          ) : null}
        </>
      }
      actions={actions}
      keyRow={
        <>
          <span className='min-w-0 truncate text-xs text-muted-foreground'>
            {row.warehouseName}
          </span>
          <span className='shrink-0 text-sm font-semibold tabular-nums'>
            {formatDecimal(row.quantity, 4)} {row.unit}
          </span>
        </>
      }
    >
      <CardField
        label={t('devTools.designSamples.itemCode')}
        value={row.itemCode}
        terms={terms}
      />
      <CardField
        label={t('devTools.designSamples.spec')}
        value={row.spec}
      />
      <CardField
        label={t('devTools.designSamples.batchNo')}
        value={row.batchNo}
        terms={terms}
      />
    </CardShell>
  );
}
