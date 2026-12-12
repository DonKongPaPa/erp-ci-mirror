import {
  Dash,
  PageField,
  SelectField,
  CellField,
} from '#components/erp/page-fields';

import { useTranslation } from '@nocobase/i18n/client';

import { type ReactElement } from 'react';

import { StatusBadge } from '#components/status-badge';

import type { TransferStatus } from './client.js';

const TONES: Readonly<Record<TransferStatus, 'neutral' | 'info' | 'success'>> = {
  draft: 'info',
  posted: 'success',
  void: 'neutral',
};

export function TransferStatusBadge({
  status,
}: {
  readonly status: TransferStatus;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <StatusBadge size='sm' tone={TONES[status] ?? 'neutral'}>
      {t(`transfer.status.${status}`)}
    </StatusBadge>
  );
}

export { Dash, PageField, SelectField, CellField };
