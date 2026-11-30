import type { Translate } from '#components/erp/messages';

/** 服务端的 goodRate 是 0–1；显示为百分比，去掉无意义的 .0。 */
export function goodRateText(rate: number): string {
  if (!Number.isFinite(rate)) return '0%';
  return `${Number((rate * 100).toFixed(1))}%`;
}

export function statusText(t: Translate, status: string): string {
  return status === 'posted'
    ? t('workReports.status.posted')
    : t('workReports.status.draft');
}

export function inspectionStatusText(
  t: Translate,
  status: 'notInspected' | 'inspected' | null | undefined,
): string {
  return status === 'inspected'
    ? t('workReports.inspectionStatus.inspected')
    : t('workReports.inspectionStatus.notInspected');
}

export function operationOptionText(
  t: Translate,
  option: {
    readonly stepNo: number;
    readonly operation: { readonly code?: string; readonly name?: string } | null;
    readonly goodQty: number;
    readonly badQty: number;
    readonly planQty: number;
  },
): string {
  const name = option.operation?.name ?? option.operation?.code ?? '';
  return t('workReports.operation.option', {
    step: option.stepNo,
    name,
    good: option.goodQty,
    bad: option.badQty,
    plan: option.planQty,
  });
}
