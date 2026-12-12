import {
  Dash,
  SelectField,
} from '#components/erp/page-fields';

import { useTranslation } from '@nocobase/i18n/client';

import { type ReactElement } from 'react';

import { StatusBadge } from '#components/status-badge';

import type { DocStatus } from './client.js';

const TONES: Readonly<Record<DocStatus, 'neutral' | 'info' | 'success'>> = {
  draft: 'info',
  posted: 'success',
  void: 'neutral',
};

/** 状态徽标：颜色只是辅助，文字写明状态（中文草稿 / 已过账 / 已作废）。 */
export function ProductionStatusBadge({
  status,
}: {
  readonly status: DocStatus;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <StatusBadge size='sm' tone={TONES[status] ?? 'neutral'}>
      {t(`productionMaterials.status.${status}`)}
    </StatusBadge>
  );
}

export { Dash, SelectField };
