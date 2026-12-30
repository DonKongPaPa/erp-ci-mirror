import type { useTranslation } from '@nocobase/i18n/client';

import type { PickerLabels } from '#components/erp/archive-picker';

/** 档案选择器在打样页里的文案：页面把字段名与单位传进来，控件内不再调 `t()`。 */
export function pickerLabels(
  t: ReturnType<typeof useTranslation>['t'],
  field: string,
  unit: string,
): PickerLabels {
  return {
    all: t('devTools.designSamples.all'),
    selected: t('devTools.designSamples.picker.selected'),
    unit,
    title: t('devTools.designSamples.picker.title', { label: field }),
    description: t('devTools.designSamples.picker.description'),
    searchPlaceholder: t('devTools.designSamples.picker.searchPlaceholder'),
    selectedRegion: t('devTools.designSamples.picker.selectedRegion'),
    noMatch: t('devTools.designSamples.picker.noMatch'),
    clear: t('devTools.designSamples.picker.clear'),
    confirm: t('devTools.designSamples.picker.confirm'),
    remove: t('devTools.designSamples.picker.remove'),
  };
}
