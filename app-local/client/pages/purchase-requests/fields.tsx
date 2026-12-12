import {
  Dash,
  PageField,
  SelectField,
  CellField,
} from '#components/erp/page-fields';

import { useTranslation } from '@nocobase/i18n/client';

import { type ReactElement } from 'react';

import { StatusBadge } from '#components/status-badge';

import type { RequestStatus } from './client.js';

const TONES: Readonly<
  Record<RequestStatus, 'neutral' | 'info' | 'success' | 'warning'>
> = {
  draft: 'neutral',
  approving: 'info',
  approved: 'success',
  rejected: 'warning',
  void: 'neutral',
  converted: 'success',
};

/** 状态徽标：颜色只是辅助，文字写明状态。 */
export function RequestStatusBadge({
  status,
}: {
  readonly status: RequestStatus;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <StatusBadge size='sm' tone={TONES[status] ?? 'neutral'}>
      {t(`purchaseRequests.status.${status}`)}
    </StatusBadge>
  );
}

export { Dash, PageField, SelectField, CellField };
