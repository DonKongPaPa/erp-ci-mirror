import {
  Dash,
  PageField,
  SelectField,
  CellField,
} from '#components/erp/page-fields';

import { useTranslation } from '@nocobase/i18n/client';

import { type ReactElement } from 'react';

import { StatusBadge } from '#components/status-badge';

import type { StocktakingStatus } from './client.js';

const TONES: Readonly<
  Record<StocktakingStatus, 'neutral' | 'info' | 'success'>
> = {
  staging: 'info',
  finished: 'success',
  void: 'neutral',
};

/** 状态徽标：颜色只是辅助，文字写明状态。 */
export function StocktakingStatusBadge({
  status,
}: {
  readonly status: StocktakingStatus;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <StatusBadge size='sm' tone={TONES[status] ?? 'neutral'}>
      {t(`stocktaking.status.${status}`)}
    </StatusBadge>
  );
}

export { Dash, PageField, SelectField, CellField };
