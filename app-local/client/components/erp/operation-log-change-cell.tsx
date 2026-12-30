import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

import {
  CHANGE_FIELD_KEYS,
  CHANGE_VALUE_KEYS,
  changeEntries,
  localized,
  shownValue,
} from './operation-log-shared.js';

/** 变更明细全文：每条改动的字段与改前 / 改后值（或只标「改过」）。 */
export function ChangeCell({ value }: { readonly value: unknown }): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const entries = changeEntries(value);
  if (entries.length === 0)
    return <span className='text-muted-foreground'>—</span>;
  const fieldLabel = (raw: string) => localized(raw, CHANGE_FIELD_KEYS, t);
  const valueLabel = (raw: string) => localized(raw, CHANGE_VALUE_KEYS, t);
  const internalIdText = t('operationLog.changeValues.internalId');
  return (
    <ul className='flex min-w-0 flex-col gap-1'>
      {entries.map((entry) => {
        const hasBefore = Object.hasOwn(entry, 'before');
        const hasAfter = Object.hasOwn(entry, 'after');
        const before = hasBefore
          ? shownValue(entry.before, valueLabel, locale, internalIdText)
          : '—';
        const after = hasAfter
          ? shownValue(entry.after, valueLabel, locale, internalIdText)
          : '—';
        return (
          <li
            key={`${entry.field}:${before}:${after}`}
            className='wrap-anywhere'
          >
            <span className='font-medium'>{fieldLabel(entry.field)}</span>
            {hasBefore || hasAfter ? (
              <span>
                {': '}
                {before}
                {' → '}
                {after}
              </span>
            ) : (
              <span>{`: ${t('operationLog.changed')}`}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
