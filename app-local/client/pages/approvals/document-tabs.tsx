import { useTranslation } from '@nocobase/i18n/client';
import { type ReactElement } from 'react';

import { DetailFields } from '#components/erp/detail';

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
      <DetailFields
        layout='stack'
        fields={Object.entries(snapshot).map(([key, value]) => ({
          label: snapshotLabel(t, key),
          value: textOf(value),
        }))}
      />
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
