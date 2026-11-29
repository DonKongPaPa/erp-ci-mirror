import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

import { StatusBadge } from '#components/status-badge';

import { formatAmount } from '../orders/model.js';
import {
  CellField,
  Dash,
  NumberInput,
  PageField,
  SelectField,
} from '../stocktaking/fields.js';
import type { OutsourceStatus } from './client.js';

export { CellField, Dash, NumberInput, PageField, SelectField };

const TONES: Readonly<Record<OutsourceStatus, 'info' | 'warning' | 'success' | 'neutral'>> = {
  draft: 'info',
  issued: 'warning',
  completed: 'success',
  void: 'neutral',
};

/** 状态徽标：颜色只是辅助，中文文字写明状态。 */
export function OutsourceStatusBadge({
  status,
}: {
  readonly status: OutsourceStatus;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <StatusBadge size='sm' tone={TONES[status] ?? 'neutral'}>
      {t(`outsourcing.status.${status}`)}
    </StatusBadge>
  );
}

/** 金额统一走 orders 的 formatAmount，右对齐。 */
export function Money({ value }: { readonly value: number | null | undefined }): ReactElement {
  const { locale } = useLocale();
  if (value === null || value === undefined)
    return <span className='text-right text-muted-foreground'>—</span>;
  return (
    <span className='text-right tabular-nums'>{formatAmount(value, locale)}</span>
  );
}
