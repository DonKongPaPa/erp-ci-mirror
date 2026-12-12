import {
  Dash,
  PageField,
  SelectField,
} from '#components/erp/page-fields';

import { useTranslation } from '@nocobase/i18n/client';

import { type ReactElement } from 'react';

import { StatusBadge } from '#components/status-badge';

import type { RequestDocType, RequestStatus } from './client.js';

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
      {t(`financeRequestDocs.status.${status}`)}
    </StatusBadge>
  );
}

/** 单据类型徽标：请款与报销共用一张表，列表与详情都要写明是哪一种。 */
export function RequestDocTypeBadge({
  docType,
}: {
  readonly docType: RequestDocType;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <StatusBadge size='sm' tone='neutral'>
      {t(`financeRequestDocs.docTypes.${docType}`)}
    </StatusBadge>
  );
}

export interface Choice {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
}

export { Dash, PageField, SelectField };
