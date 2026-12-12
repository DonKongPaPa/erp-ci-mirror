import type { ComponentProps, ReactElement, ReactNode } from 'react';
import { Fragment } from 'react';

import { RecordLink } from '#components/record-link';
import { Skeleton } from '#components/ui/skeleton';

/**
 * 手机列表卡（规则 43）：首行记录链接 + 状态徽标，随后最多三项关键字段，末尾行操作。
 * 关键字段只放扫视要用的那几项；其余列留在桌面表格与详情，不在卡上重复。
 */
export const RECORD_CARD_FIELD_LIMIT = 3;

export interface RecordCardField {
  readonly label: string;
  readonly value: ReactNode;
}

export interface RecordCardProps {
  /** 记录详情的地址；带上当前列表的查询串，从详情返回时筛选与页码还在。 */
  readonly to: ComponentProps<typeof RecordLink>['to'];
  /** 记录链接的文字：单号或名称。 */
  readonly title: ReactNode;
  /** 首行右侧的状态徽标；没有状态字段的记录不传。 */
  readonly status?: ReactNode;
  /** 按扫视顺序排列的关键字段；超过三项的部分不画。 */
  readonly fields: readonly RecordCardField[];
  /** 行的「⋮」菜单（`card.actions`），放在卡片末尾。 */
  readonly actions?: ReactNode;
}

export function RecordCard({
  to,
  title,
  status,
  fields,
  actions,
}: RecordCardProps): ReactElement {
  return (
    <article
      data-slot='record-card'
      className='flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-4 text-sm'
    >
      <div className='flex min-w-0 items-start justify-between gap-2'>
        <RecordLink to={to} className='min-w-0 break-words'>
          {title}
        </RecordLink>
        {status === undefined || status === null ? null : (
          <div className='min-w-0 shrink-0'>{status}</div>
        )}
      </div>
      {fields.length === 0 ? null : (
        <dl className='grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1'>
          {fields.slice(0, RECORD_CARD_FIELD_LIMIT).map((field) => (
            <Fragment key={field.label}>
              <dt className='text-muted-foreground'>{field.label}</dt>
              <dd className='break-words'>{field.value}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      {actions === undefined || actions === null ? null : (
        <div className='flex justify-end'>{actions}</div>
      )}
    </article>
  );
}

/** 首次加载时的骨架卡：与记录卡同高，手机不闪表格。 */
export function RecordCardSkeleton(): ReactElement {
  return (
    <div
      data-slot='record-card'
      className='flex flex-col gap-2 rounded-lg border bg-card p-4'
    >
      <Skeleton aria-hidden='true' className='h-5 w-3/5' />
      <Skeleton aria-hidden='true' className='h-4 w-1/2' />
    </div>
  );
}
