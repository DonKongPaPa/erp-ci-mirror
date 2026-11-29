import { useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

import { StatusBadge } from '#components/status-badge';

import type { ShortageStatus } from './client.js';

const TONES: Readonly<Record<ShortageStatus, 'info' | 'success' | 'neutral'>> = {
  draft: 'info',
  converted: 'success',
  void: 'neutral',
};

/** 缺料行缺口大于零时的强调底色；颜色只是辅助，数字本身也写出来。 */
export const SHORTAGE_HIGHLIGHT_CLASS = 'bg-destructive/10';

/** 状态徽标：文字写明状态，颜色只是辅助。 */
export function ShortageStatusBadge({
  status,
}: {
  readonly status: ShortageStatus;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <StatusBadge size='sm' tone={TONES[status] ?? 'neutral'}>
      {t(`materialShortages.status.${status}`)}
    </StatusBadge>
  );
}
