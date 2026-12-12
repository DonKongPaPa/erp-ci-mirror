import {
  Dash,
  PageField,
} from '#components/erp/page-fields';

import { useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

import { StatusBadge } from '#components/status-badge';

import type { FinanceRecord } from './client.js';

/** 财务记录的状态徽标：草稿灰、已登记绿、已作废灰（带字）。 */
export function FinanceStatusBadge({
  record,
}: {
  readonly record: Pick<FinanceRecord, 'status'>;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <StatusBadge size='sm' tone={record.status === 'confirmed' ? 'success' : 'neutral'}>
      {t(`finance.status.${record.status}`)}
    </StatusBadge>
  );
}

export { Dash, PageField as FinanceField };
