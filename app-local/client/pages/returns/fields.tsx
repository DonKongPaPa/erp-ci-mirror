import {
  Dash,
  PageField,
  SelectField,
  CellField,
} from '#components/erp/page-fields';

import { useTranslation } from '@nocobase/i18n/client';

import { type ReactElement } from 'react';

import { StatusBadge } from '#components/status-badge';

import type { ReturnStatus } from './client.js';

const TONES: Readonly<Record<ReturnStatus, 'neutral' | 'info' | 'success'>> = {
  draft: 'info',
  posted: 'success',
  void: 'neutral',
};

/** 状态徽标：颜色只是辅助，文字写明状态。 */
export function ReturnStatusBadge({
  status,
}: {
  readonly status: ReturnStatus;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <StatusBadge size='sm' tone={TONES[status] ?? 'neutral'}>
      {t(`returns.status.${status}`)}
    </StatusBadge>
  );
}

export { Dash, PageField, SelectField, CellField };
