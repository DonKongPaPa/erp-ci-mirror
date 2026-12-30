import { useTranslation } from '@nocobase/i18n/client';
import { type ReactElement } from 'react';

import { DetailFields } from '#components/erp/detail';
import { CorrectionDetailList } from '#components/erp/correction-records';
import type { CorrectionDetailResponse } from '#components/erp/correction-shared';
import { useListData } from '#hooks/use-list-data';

import type { ApprovalDetail } from './client.js';
import { snapshotLabel } from './model.js';

/** 快照只按键值显示，但键先过词条映射，不把裸英文键直接给用户看。 */
export function SnapshotContent({
  detail,
}: {
  readonly detail: ApprovalDetail;
}): ReactElement {
  const { t } = useTranslation();
  const round =
    detail.rounds.find((item) => item.round === detail.currentRound) ??
    detail.rounds.at(-1);
  const snapshot = round?.snapshot ?? {};
  return (
    <div data-testid='approval-snapshot'>
      {detail.collectionName === 'documentCorrections' ? (
        <CorrectionSnapshotDetails
          detail={detail}
          fallbackReason={textOf(snapshot.reason)}
        />
      ) : (
        <DetailFields
          layout='stack'
          fields={Object.entries(snapshot).map(([key, value]) => ({
            label: snapshotLabel(t, key),
            value: textOf(value),
          }))}
        />
      )}
    </div>
  );
}

/** 更正审批：审批人看得到原因与每一行改前改后（取自更正申请，复用更正模块的字段标签表）。 */
function CorrectionSnapshotDetails({
  detail,
  fallbackReason,
}: {
  readonly detail: ApprovalDetail;
  readonly fallbackReason: string;
}): ReactElement {
  const { t } = useTranslation();
  const request = useListData<{ data: CorrectionDetailResponse }>(
    `document-corrections/${encodeURIComponent(detail.dataKey)}`,
    { active: detail.dataKey !== '' },
  );
  const item = request.data?.data;
  const reason = item?.reason ?? fallbackReason;
  return (
    <div
      data-testid='approval-correction-details'
      className='flex min-w-0 flex-col gap-3 text-sm'
    >
      <div className='flex min-w-0 flex-col gap-1'>
        <span className='font-medium'>
          {t('documentCorrections.fields.reason')}
        </span>
        <span className='wrap-anywhere'>
          {reason === '' ? (
            <span className='text-muted-foreground'>—</span>
          ) : (
            reason
          )}
        </span>
      </div>
      {item !== undefined ? (
        <div className='flex min-w-0 flex-col gap-1'>
          <span className='font-medium'>
            {t('documentCorrections.fields.details')}
          </span>
          <CorrectionDetailList details={item.details} />
        </div>
      ) : null}
    </div>
  );
}

function textOf(value: unknown): string {
  // 空值交给 DetailFields 画统一的「—」，这里只负责按键转文字。
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(textOf).join(', ');
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}
