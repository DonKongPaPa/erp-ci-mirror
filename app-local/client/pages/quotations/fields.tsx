import {
  Dash,
} from '#components/erp/page-fields';

import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

import { DateField } from '#components/erp/date-field';
import { DetailFields } from '#components/erp/detail';
import { StatusBadge } from '#components/status-badge';

import type { Quotation, QuotationStatus } from './client.js';
import { formatAmount, formatNumber } from './model.js';

const TONES = {
  draft: 'neutral',
  confirmed: 'info',
  converted: 'success',
  void: 'neutral',
} as const;

export function QuotationStatusBadge({
  status,
}: {
  readonly status: QuotationStatus;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <StatusBadge size='sm' tone={TONES[status] ?? 'neutral'}>
      {t(`quotations.status.${status}`)}
    </StatusBadge>
  );
}

/** 有效期过了不拦业务，只在列表与详情标出来（标记由服务端算）。 */
export function ExpiredBadge(): ReactElement {
  const { t } = useTranslation();
  return (
    <StatusBadge size='sm' tone='warning'>
      {t('quotations.expired')}
    </StatusBadge>
  );
}

/** 六个只读合计：全部来自服务端响应，页面一个都不算。 */
export function QuotationTotals({
  quotation,
}: {
  readonly quotation: Quotation | null;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const number = (value: number | null | undefined): ReactElement =>
    value === null || value === undefined ? (
      <Dash />
    ) : (
      <span className='tabular-nums'>{formatNumber(value, locale)}</span>
    );
  const money = (value: number | null | undefined): ReactElement =>
    value === null || value === undefined ? (
      <Dash />
    ) : (
      <span className='tabular-nums'>{formatAmount(value, locale)}</span>
    );
  const rows = [
    ['totalQty', t('quotations.fields.totalQty'), number(quotation?.totalQty)],
    ['taxIncludedTotal', t('quotations.fields.taxIncludedTotal'), money(quotation?.taxIncludedTotal)],
    ['taxExcludedTotal', t('quotations.fields.taxExcludedTotal'), money(quotation?.taxExcludedTotal)],
    ['taxTotal', t('quotations.fields.taxTotal'), money(quotation?.taxTotal)],
    ['discountAmount', t('quotations.fields.discountAmount'), money(quotation?.discountAmount)],
    ['payableTotal', t('quotations.fields.payableTotal'), money(quotation?.payableTotal)],
  ] as const;
  return (
    <DetailFields
      layout='stack'
      fields={rows.map(([key, label, value]) => ({
        label,
        value: (
          <span data-testid={`quotation-${key.replace(/([A-Z])/gu, '-$1').toLowerCase()}`}>
            {value}
          </span>
        ),
      }))}
    />
  );
}

/**
 * 有效期筛选：共享日期字段给出 `YYYY-MM-DD`，端点的 `validFrom` / `validTo` 收的就是日子，
 * 不是 ISO 时间串。
 */
export function DayFilter({
  label,
  value,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (day: string) => void;
}): ReactElement {
  return (
    <DateField
      key={value}
      className='w-44'
      label={label}
      value={value}
      onChange={(next) => {
        if (next !== value) onChange(next);
      }}
    />
  );
}

export { Dash };
