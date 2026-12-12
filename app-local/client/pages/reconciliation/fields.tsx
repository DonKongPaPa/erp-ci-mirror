import {
  Dash,
  PageField,
} from '#components/erp/page-fields';

import { useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

import { StatusBadge } from '#components/status-badge';

import type { ReconStatus } from './client.js';

/** 单据状态：草稿灰、已登记绿、已作废灰（带字）。 */
export function DocStatusBadge({ status }: { readonly status: string }): ReactElement {
  const { t } = useTranslation();
  return (
    <StatusBadge size='sm' tone={status === 'confirmed' ? 'success' : 'neutral'}>
      {t(`reconciliation.status.${status}`)}
    </StatusBadge>
  );
}

/** 核销状态由两列金额算：未核销、部分核销、已核销。 */
export function ReconStatusBadge({ status }: { readonly status: ReconStatus }): ReactElement {
  const { t } = useTranslation();
  return (
    <StatusBadge size='sm' tone={status === 'settled' ? 'success' : status === 'partial' ? 'warning' : 'neutral'}>
      {t(`reconciliation.reconStatusValues.${status}`)}
    </StatusBadge>
  );
}

export { Dash, PageField as ReconField };
