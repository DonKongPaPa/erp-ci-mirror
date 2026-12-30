import { useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

import { StatusBadge } from '#components/status-badge';
import { dateTimeText } from '#lib/format';

import type { FeedbackProgress } from './client.js';

const STAGE_KEY = {
  'needs-review': 'feedbacks.progress.stage.needs-review',
  dispatched: 'feedbacks.progress.stage.dispatched',
  discarded: 'feedbacks.progress.stage.discarded',
} as const;

const STAGE_TONE = {
  'needs-review': 'warning',
  dispatched: 'info',
  discarded: 'neutral',
} as const;

/** 列表进度列：阶段、初筛一句话或工单的一句话摘要。 */
export function FeedbackProgressCell({
  progress,
}: {
  readonly progress?: FeedbackProgress | null;
}): ReactElement {
  const { t } = useTranslation();
  if (!progress) {
    return <span />;
  }
  const { stage, screening, ticket } = progress;
  if (stage === null && screening === null && ticket === null) {
    return (
      <span data-testid='feedback-progress-cell' className='text-muted-foreground'>
        -
      </span>
    );
  }
  const stateLabel = ticket
    ? t(`quality.states.${ticket.state}`, { defaultValue: ticket.state })
    : '';
  const ticketLine = ticket
    ? t('feedbacks.progress.ticketLine', {
        code: ticket.code,
        state: stateLabel,
        assignee: ticket.assigneeName ?? '-',
      })
    : null;
  return (
    <div
      data-testid='feedback-progress-cell'
      className='flex min-w-0 flex-col items-start gap-1 text-xs'
    >
      {stage ? (
        <StatusBadge tone={STAGE_TONE[stage]} size='sm'>
          {t(STAGE_KEY[stage])}
        </StatusBadge>
      ) : null}
      {ticketLine ? (
        <span className='max-w-full truncate' title={ticketLine}>
          {ticketLine}
        </span>
      ) : screening?.summary ? (
        <span
          className='max-w-full truncate text-muted-foreground'
          title={screening.summary}
        >
          {screening.summary}
        </span>
      ) : null}
    </div>
  );
}

/** 展开行与只读详情里的完整进度：初筛结果、初筛时间与工单的经办人、处理结论、关闭时间。 */
export function FeedbackProgressDetails({
  progress,
  locale,
}: {
  readonly progress?: FeedbackProgress | null;
  readonly locale: string;
}): ReactElement {
  const { t } = useTranslation();
  if (!progress) {
    return (
      <p role='status' className='text-sm text-muted-foreground'>
        -
      </p>
    );
  }
  const { stage, screening, ticket } = progress;
  if (stage === null && screening === null && ticket === null) {
    return (
      <p role='status' className='text-sm text-muted-foreground'>
        -
      </p>
    );
  }
  return (
    <div
      data-testid='feedback-progress'
      className='flex flex-col gap-2 rounded-md border bg-muted/30 p-3 text-sm'
    >
      <div className='flex flex-wrap items-center gap-2'>
        {stage ? (
          <StatusBadge tone={STAGE_TONE[stage]} size='sm'>
            {t(STAGE_KEY[stage])}
          </StatusBadge>
        ) : null}
        {screening ? (
          <span className='text-xs text-muted-foreground'>
            {t('feedbacks.progress.screenedAt', {
              time: dateTimeText(screening.createdAt, locale),
            })}
          </span>
        ) : null}
      </div>
      {screening?.summary ? (
        <p className='text-muted-foreground'>{screening.summary}</p>
      ) : null}
      {ticket ? (
        <div className='flex flex-wrap items-center gap-2 text-xs'>
          <StatusBadge tone='info' size='sm'>
            {t(`quality.states.${ticket.state}`, {
              defaultValue: ticket.state,
            })}
          </StatusBadge>
          <span>{t('feedbacks.progress.ticket', { code: ticket.code })}</span>
          <span>
            {t('feedbacks.progress.assignee', {
              name: ticket.assigneeName ?? '-',
            })}
          </span>
          {ticket.resolution ? (
            <span>
              {t('feedbacks.progress.resolution', {
                resolution: ticket.resolution,
              })}
            </span>
          ) : null}
          {ticket.closedAt ? (
            <span>
              {t('feedbacks.progress.closedAt', {
                time: dateTimeText(ticket.closedAt, locale),
              })}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
