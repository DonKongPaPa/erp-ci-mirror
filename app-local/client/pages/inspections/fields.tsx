import {
  Dash,
  PageField,
  SelectField,
  CellField,
} from '#components/erp/page-fields';

import { useTranslation } from '@nocobase/i18n/client';

import { type ReactElement } from 'react';

import { StatusBadge } from '#components/status-badge';

import type {
  InspectionScene,
  InspectionStatus,
  InspectionVerdict,
} from './client.js';

const TONES: Readonly<
  Record<InspectionStatus, 'neutral' | 'info' | 'success' | 'warning'>
> = {
  pending: 'info',
  passed: 'success',
  partial: 'warning',
  failed: 'warning',
  void: 'neutral',
};

/** 状态徽标：颜色只是辅助，文字写明状态。 */
export function InspectionStatusBadge({
  status,
}: {
  readonly status: InspectionStatus;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <StatusBadge size='sm' tone={TONES[status] ?? 'neutral'}>
      {t(`inspections.status.${status}`)}
    </StatusBadge>
  );
}

/** 场景徽标：一张检验表分 IQC / IPQC / FQC，颜色只作辅助，文字写明场景。 */
export function InspectionSceneBadge({
  scene,
}: {
  readonly scene: InspectionScene;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <StatusBadge size='sm' tone='info'>
      {t(`inspections.scene.${scene}`)}
    </StatusBadge>
  );
}

/** 判定只有通过与不通过；未判定画占位，不当成通过。 */
export function InspectionVerdictText({
  verdict,
}: {
  readonly verdict: InspectionVerdict | null | undefined;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <span className={verdict === 'fail' ? 'text-destructive' : undefined}>
      {verdict === undefined || verdict === null ? (
        <Dash />
      ) : (
        t(`inspections.verdict.${verdict}`)
      )}
    </span>
  );
}

export { Dash, PageField, SelectField, CellField };
