import type { ComponentProps, ReactElement, ReactNode } from 'react';
import { Fragment } from 'react';

import { RecordLink } from '#components/record-link';
import { useRowClickTarget } from '#components/row-link';
import { Skeleton } from '#components/ui/skeleton';
import { cn } from 'cn';

/**
 * 手机列表卡（规则 43）：首行记录链接 + 状态徽标，随后最多三项关键字段，末尾行操作。
 * 关键字段只放扫视要用的那几项；其余列留在桌面表格与详情，不在卡上重复。
 * R-101：整张卡可点进详情；标题仍是链接，行内控件与行操作不触发整卡跳转。
 */
export const RECORD_CARD_FIELD_LIMIT = 3;

export interface RecordCardField {
  readonly label: string;
  readonly value: ReactNode;
}

/**
 * 卡片上的「标签 — 值」清单：所有手机卡片共用同一套标签样式，
 * 不让页面直接渲染无列名的裸值（D-249）。`limit` 不传时画全部字段。
 */
export function RecordCardDetails({
  fields,
  limit,
  className,
}: {
  readonly fields: readonly RecordCardField[];
  readonly limit?: number;
  readonly className?: string;
}): ReactElement | null {
  const shown = limit === undefined ? fields : fields.slice(0, limit);
  if (shown.length === 0) return null;
  return (
    <dl
      data-slot='record-card-details'
      className={cn(
        'grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1',
        className,
      )}
    >
      {shown.map((field) => (
        <Fragment key={field.label}>
          <dt className='text-muted-foreground'>{field.label}</dt>
          <dd className='min-w-0 break-words'>{field.value}</dd>
        </Fragment>
      ))}
    </dl>
  );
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
  /** 需要时给整张卡一个可访问名称（例如单号）。 */
  readonly 'aria-label'?: string;
}

export interface RecordCardShellProps
  extends Omit<ComponentProps<'article'>, 'onClick' | 'onAuxClick' | 'className'> {
  /** 详情地址；不传时只是一张不可点的卡片外壳。 */
  readonly to?: ComponentProps<typeof RecordLink>['to'];
  readonly className?: string;
  readonly children: ReactNode;
  readonly 'data-slot'?: string;
  readonly 'data-testid'?: string;
}

/** 卡片外壳：整卡可点（R-101），标题与行内控件仍各自响应。 */
export function RecordCardShell({
  to,
  className,
  children,
  ...rest
}: RecordCardShellProps): ReactElement {
  const target = useRowClickTarget(to);
  return (
    <article
      {...rest}
      {...(target.onClick
        ? { onClick: target.onClick, onAuxClick: target.onAuxClick }
        : {})}
      className={cn(className, target.clickable && 'cursor-pointer')}
    >
      {children}
    </article>
  );
}

export function RecordCard({
  to,
  title,
  status,
  fields,
  actions,
  'aria-label': ariaLabel,
}: RecordCardProps): ReactElement {
  return (
    <RecordCardShell
      to={to}
      aria-label={ariaLabel}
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
        <RecordCardDetails fields={fields} limit={RECORD_CARD_FIELD_LIMIT} />
      )}
      {actions === undefined || actions === null ? null : (
        <div className='flex justify-end' data-row-link-ignore=''>
          {actions}
        </div>
      )}
    </RecordCardShell>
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
