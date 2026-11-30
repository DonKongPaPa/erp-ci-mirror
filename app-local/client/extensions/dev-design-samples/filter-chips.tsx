import { useTranslation } from '@nocobase/i18n/client';
import { XIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import { Button } from '#components/ui/button';

/** 已生效的筛选条件 chip：一个条件一枚，每枚可单独去掉，另有一条「清空」。 */
export interface FilterChip {
  readonly id: string;
  readonly label: string;
  readonly remove: () => void;
}

export function ActiveFilterChips({
  chips,
  onClear,
}: {
  readonly chips: readonly FilterChip[];
  readonly onClear: () => void;
}): ReactElement | null {
  const { t } = useTranslation();
  if (chips.length === 0) return null;
  return (
    <div
      data-testid='active-filter-chips'
      className='flex flex-wrap items-center gap-1.5'
    >
      {chips.map((chip) => (
        <Button
          key={chip.id}
          type='button'
          variant='secondary'
          size='sm'
          className='h-7 gap-1 rounded-full px-2 text-xs font-normal'
          aria-label={t('devTools.designSamples.removeFilter', {
            label: chip.label,
          })}
          onClick={chip.remove}
        >
          {chip.label}
          <XIcon aria-hidden='true' className='size-3' />
        </Button>
      ))}
      <Button
        type='button'
        variant='ghost'
        size='sm'
        className='h-7 px-2 text-xs'
        onClick={onClear}
      >
        {t('devTools.designSamples.clearFilters')}
      </Button>
    </div>
  );
}
