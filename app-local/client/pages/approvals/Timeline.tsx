import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { type ReactElement } from 'react';

import { StatusBadge } from '#components/status-badge';
import {
  Timeline,
  TimelineConnector,
  TimelineContent,
  TimelineIcon,
} from '#components/ui/timeline';

import type { ApprovalDetail, RecordRow } from './client.js';
import {
  formatTime,
  nodeLabel,
  originLabel,
  recordStatusLabel,
} from './model.js';

/**
 * 时间线按轮分组：详情端点的记录行带 roundId，按轮的 id 归位；
 * 每组内保持服务端的 seq 顺序，转交与加签的行也落在产生的那一轮。
 *
 * 结构用 `#components/ui/timeline`（shadcn 系 timDeHof/shadcn-timeline 的移植）：
 * `Timeline` 当 ol，每条记录用它的圆点与连接线。`TimelineItem` 本身装不下审批
 * 记录这一行——它的 date/title/description 只收字符串，日期列的 dateTime 属性
 * 对非 ISO 的时间串会抛异常，而这里的状态徽章、转交/加签标记与备注都是结构化的
 * 内容 —— 所以按组件导出的零件（TimelineIcon / TimelineConnector / TimelineContent）
 * 自行成条，行的内容保持原样。
 */
export function ApprovalTimeline({
  detail,
}: {
  readonly detail: ApprovalDetail;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const rounds = [...detail.rounds].sort((a, b) => b.round - a.round);
  const records = [...detail.records].sort((a, b) => a.seq - b.seq);
  const grouped = rounds.map((round) => ({
    round,
    rows: records.filter((record) => record.roundId === round.id),
  }));
  const roundIds = new Set(rounds.map((round) => round.id));
  const orphans = records.filter(
    (record) =>
      typeof record.roundId !== 'string' || !roundIds.has(record.roundId),
  );
  return (
    <div data-testid='approval-timeline' className='flex flex-col gap-5'>
      {grouped.map(({ round, rows }) => (
        <section
          key={round.id}
          data-testid={`approval-round-group-${round.round}`}
          className='flex flex-col gap-2'
        >
          <div data-testid='approval-round'>
            <StatusBadge tone='neutral' size='sm'>
              {t('approvals.detail.round', { round: round.round })}
            </StatusBadge>
          </div>
          {rows.length === 0 ? (
            <p className='text-sm text-muted-foreground'>
              {t('approvals.timeline.noRecords')}
            </p>
          ) : (
            <Timeline size='sm' className='py-0'>
              {rows.map((record, index) => (
                <TimelineRow
                  key={record.id}
                  record={record}
                  locale={locale}
                  last={index === rows.length - 1}
                />
              ))}
            </Timeline>
          )}
        </section>
      ))}
      {orphans.length > 0 ? (
        <section
          data-testid='approval-round-group-other'
          className='flex flex-col gap-2'
        >
          <Timeline size='sm' className='py-0'>
            {orphans.map((record, index) => (
              <TimelineRow
                key={record.id}
                record={record}
                locale={locale}
                last={index === orphans.length - 1}
              />
            ))}
          </Timeline>
        </section>
      ) : null}
    </div>
  );
}

function TimelineRow({
  record,
  locale,
  last,
}: {
  readonly record: RecordRow;
  readonly locale: string;
  readonly last: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const weak = record.origin === 'delegated' || record.origin === 'added';
  return (
    <li
      data-testid='approval-record'
      data-origin={record.origin}
      className='relative w-full'
    >
      <div className='grid grid-cols-[auto_minmax(0,1fr)] items-start gap-3'>
        <div className='flex flex-col items-center'>
          <TimelineIcon iconSize='sm' color={weak ? 'muted' : 'primary'} />
          {!last ? (
            <TimelineConnector
              color={weak ? 'muted' : 'primary'}
              className='mt-2 h-16'
            />
          ) : null}
        </div>
        <TimelineContent className='gap-2 py-0'>
          <div className='flex flex-wrap items-center gap-2'>
            <StatusBadge tone='neutral' size='sm'>
              {recordStatusLabel(t, record.status)}
            </StatusBadge>
            {weak ? (
              <span className='font-medium'>
                {record.origin === 'delegated'
                  ? t('approvals.timeline.delegated')
                  : t('approvals.timeline.added')}
              </span>
            ) : null}
            <span>
              {record.assigneeName ?? t('approvals.timeline.unknownPerson')}
            </span>
            <span className='text-xs text-muted-foreground'>
              {nodeLabel(t, record.nodeKey)}
            </span>
            <span className='text-xs text-muted-foreground'>
              {formatTime(record.actedAt, locale)}
            </span>
            <span className='text-xs text-muted-foreground'>
              {originLabel(t, record.origin)}
            </span>
          </div>
          {record.comment ? (
            <p className='whitespace-pre-wrap'>{record.comment}</p>
          ) : null}
        </TimelineContent>
      </div>
    </li>
  );
}
