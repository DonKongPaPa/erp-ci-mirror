import { useLocale, useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

import { formatAmount } from '../../pages/orders/model.js';

/** R-138：作废预览的目标行（服务端 label 已按请求语言翻译）。 */
export interface VoidEffectTarget {
  readonly docType: string;
  readonly docNo: string;
  readonly field: string;
  readonly label: string;
  readonly before: number | string;
  readonly after: number | string;
}

/**
 * 作废弹窗里的「改前 → 改后」列表：金额按当前语言格式化，核销状态走状态词条，
 * 单据类型只认四个已知类型，未知时原样显示。
 */
export function VoidEffectList({ targets }: {
  readonly targets: readonly VoidEffectTarget[];
}): ReactElement {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const docTypeLabel = (docType: string): string => {
    switch (docType) {
      case 'salesOrders': return t('voidReason.docTypes.salesOrders');
      case 'purchaseOrders': return t('voidReason.docTypes.purchaseOrders');
      case 'receivableRecons': return t('voidReason.docTypes.receivableRecons');
      case 'payableRecons': return t('voidReason.docTypes.payableRecons');
      default: return docType;
    }
  };
  const valueText = (target: VoidEffectTarget, value: number | string): string => {
    if (typeof value === 'number') return formatAmount(value, locale);
    if (target.field === 'reconStatus') {
      return t(`reconciliation.reconStatusValues.${value}`, { defaultValue: value });
    }
    return value;
  };
  return (
    <div className='flex flex-col gap-1 text-sm' data-testid='void-effect-list'>
      <span className='font-medium'>{t('voidReason.effectTitle')}</span>
      <ul className='list-disc pl-4'>
        {targets.map((target) => (
          <li
            key={`${target.docType}-${target.docNo}-${target.field}-${String(target.before)}-${String(target.after)}`}
            className='tabular-nums'
          >
            {`${docTypeLabel(target.docType)} ${target.docNo} ${target.label} ${valueText(target, target.before)} → ${valueText(target, target.after)}`}
          </li>
        ))}
      </ul>
    </div>
  );
}
