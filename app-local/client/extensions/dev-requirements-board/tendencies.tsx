import { useApiClient } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useCallback, useEffect, useState, type ReactElement } from 'react';

import { Badge } from '#components/ui/badge';
import { Button } from '#components/ui/button';

/**
 * R-088 看板的「倾向」页签：十个维度的表、每条结论后的证据链接、每维一条「这条不对」。
 * 只读画像的统计，按下纠正只追加一条本机信号（端点写到 `.local/`，不入库）。
 */

import type { TendencySnapshot } from './model.js';

/** 证据编号落到它来源的开发页面：FB 到反馈页，F 到台账汇总的倾向页，确认事项到待确认事项页。 */
function evidenceHref(id: string): string {
  const base = id.startsWith('FB-')
    ? '/dev/feedback'
    : /^F-\d+$/u.test(id)
      ? '/dev/tendencies'
      : '/dev/confirmations';
  return `${base}#${encodeURIComponent(id)}`;
}

function EvidenceLinks({
  ids,
}: {
  readonly ids: readonly string[];
}): ReactElement {
  const { t } = useTranslation();
  if (ids.length === 0) return <span className='text-muted-foreground'>—</span>;
  return (
    <span className='flex flex-wrap gap-1'>
      {ids.map((id) => (
        <a
          key={id}
          href={evidenceHref(id)}
          className='break-words text-xs underline underline-offset-2'
          title={t('devTools.requirementsBoard.evidenceHint')}
        >
          {id}
        </a>
      ))}
    </span>
  );
}

export default function TendenciesBoard(): ReactElement {
  const api = useApiClient();
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<TendencySnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [correcting, setCorrecting] = useState<string | null>(null);

  const load = useCallback((): (() => void) => {
    const controller = new AbortController();
    void api
      .request<{ data: TendencySnapshot }>({
        path: '/dev/tendencies',
        signal: controller.signal,
      })
      .then((body) => {
        if (!controller.signal.aborted) setSnapshot(body.data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [api]);

  useEffect(() => load(), [load]);

  const correct = (dimension: string): void => {
    setCorrecting(dimension);
    setFailed(false);
    void api
      .request({
        path: `/dev/tendencies/${encodeURIComponent(dimension)}/corrections`,
        method: 'POST',
        json: {},
      })
      .then(() => load())
      .catch(() => setFailed(true))
      .finally(() => setCorrecting(null));
  };

  if (failed)
    return (
      <p role='alert'>{t('devTools.requirementsBoard.tendenciesLoadFailed')}</p>
    );
  if (!snapshot)
    return <p>{t('devTools.requirementsBoard.tendenciesLoading')}</p>;

  return (
    <div className='flex flex-col gap-4' data-testid='tendencies-board'>
      <div className='flex flex-wrap items-center gap-2 text-sm text-muted-foreground'>
        <span>
          {t('devTools.requirementsBoard.tendenciesTotal', {
            count: snapshot.signals.total,
          })}
        </span>
        <span>
          {t('devTools.requirementsBoard.tendenciesUnmapped', {
            count: snapshot.signals.unmapped,
          })}
        </span>
        <span>
          {t('devTools.requirementsBoard.generatedAt', {
            at: snapshot.generatedAt,
          })}
        </span>
        <Badge variant='outline'>
          {t('devTools.requirementsBoard.tendenciesAdminOnly')}
        </Badge>
      </div>
      <div className='overflow-x-auto'>
        <table
          className='w-full text-left text-sm'
          data-testid='tendencies-table'
        >
          <thead className='text-xs text-muted-foreground'>
            <tr>
              <th>{t('devTools.requirementsBoard.tendencyDimension')}</th>
              <th>{t('devTools.requirementsBoard.tendencySamples')}</th>
              <th>{t('devTools.requirementsBoard.tendencyAccepted')}</th>
              <th>{t('devTools.requirementsBoard.tendencyOverturned')}</th>
              <th>{t('devTools.requirementsBoard.tendencySupplemented')}</th>
              <th>{t('devTools.requirementsBoard.tendencyConclusion')}</th>
              <th>{t('devTools.requirementsBoard.tendencyEvidence')}</th>
              <th>{t('devTools.requirementsBoard.tendencyCorrection')}</th>
            </tr>
          </thead>
          <tbody>
            {snapshot.dimensions.map((dimension) => (
              <tr
                key={dimension.id}
                data-testid={`tendency-row-${dimension.id}`}
              >
                <td className='whitespace-nowrap font-medium'>
                  {dimension.label}
                </td>
                <td>{dimension.samples}</td>
                <td>{dimension.accepted}</td>
                <td>{dimension.overturned}</td>
                <td>{dimension.supplemented}</td>
                <td className='min-w-0 break-words'>{dimension.conclusion}</td>
                <td className='min-w-0'>
                  <EvidenceLinks ids={dimension.evidence} />
                </td>
                <td>
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    data-testid={`correct-${dimension.id}`}
                    disabled={correcting !== null}
                    onClick={() => correct(dimension.id)}
                  >
                    {t('devTools.requirementsBoard.tendencyCorrect')}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
