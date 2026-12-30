import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

import { Dash } from '#components/erp/page-fields';

import type { StockSatisfaction } from './client.js';
import { formatNumber } from './model.js';

/** A2-F01：订单行上的库存满足情况只要够不够 / 缺多少，不显示库存绝对数字。 */
export function StockSatisfactionCell({
  value,
  sameItemLines = 1,
  purchaseRequestedQty = 0,
}: {
  readonly value: StockSatisfaction | undefined;
  /** 同一物料在本单出现的行数；大于 1 时追加合并计算提示，由客户端计数。 */
  readonly sameItemLines?: number;
  /** R-130 第一片：这一行的在途请购数量；大于 0 时追加一句「已提请购 N」。 */
  readonly purchaseRequestedQty?: number;
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const status = value === undefined || value.status === 'untracked'
    ? (
      <span data-testid='stock-satisfaction' data-status='untracked'>
        <Dash />
      </span>
    )
    : value.status === 'shortage'
      ? (
        <span data-testid='stock-satisfaction' data-status='shortage' className='tabular-nums'>
          {t('orderDocs.stock.shortage', {
            qty: formatNumber(value.shortageQty ?? 0, locale),
          })}
        </span>
      )
      : (
        <span data-testid='stock-satisfaction' data-status='sufficient'>
          {t('orderDocs.stock.sufficient')}
        </span>
      );
  return (
    <span className='flex min-w-0 flex-wrap items-baseline gap-x-1 gap-y-0.5 whitespace-normal'>
      {status}
      {purchaseRequestedQty > 0 ? (
        <span
          data-testid='stock-purchase-requested'
          className='min-w-0 break-words text-xs text-muted-foreground tabular-nums'
        >
          {t('orderDocs.stock.purchaseRequested', {
            qty: formatNumber(purchaseRequestedQty, locale),
          })}
        </span>
      ) : null}
      {sameItemLines > 1 ? (
        <span
          data-testid='stock-same-item-hint'
          className='min-w-0 break-words text-xs text-muted-foreground'
        >
          {t('orderDocs.stock.sameItemMerged', { count: sameItemLines })}
        </span>
      ) : null}
    </span>
  );
}

/** R-022 R022-02：按物料汇总的现存量数字；没有数字（服务类物料）画 —，不画 0。 */
export function OnHandQtyCell({
  value,
}: {
  readonly value: number | undefined;
}): ReactElement {
  const { locale } = useLocale();
  return value === undefined ? (
    <Dash />
  ) : (
    <span data-testid='on-hand-qty' className='tabular-nums'>
      {formatNumber(value, locale)}
    </span>
  );
}
