import { useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

import { FormApi, FormField, FormGrid } from '#components/erp/form-dialog';
import { Input } from '#components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';

import type { QuotationInputMode } from './client.js';
import type { ParamFormValues } from './model.js';

const INPUT_MODES: readonly QuotationInputMode[] = ['manual', 'auto'];

/** 报价参数的表单，新建与编辑共用；输入方式收手动输入 / 自动计算两档。 */
export function ParamFields({
  form,
}: {
  readonly form: FormApi<ParamFormValues>;
}): ReactElement {
  const { t } = useTranslation();
  const values = form.values;
  return (
    <FormGrid>
      <FormField name='name' label={t('quotationParams.fields.name')} required>
        {(id, invalid) => (
          <Input
            id={id}
            aria-invalid={invalid}
            value={values.name}
            onChange={(event) => form.set('name', event.target.value)}
          />
        )}
      </FormField>
      <FormField name='unit' label={t('quotationParams.fields.unit')} required>
        {(id, invalid) => (
          <Input
            id={id}
            aria-invalid={invalid}
            value={values.unit}
            onChange={(event) => form.set('unit', event.target.value)}
          />
        )}
      </FormField>
      <FormField name='inputMode' label={t('quotationParams.fields.inputMode')} required>
        {(id) => (
          <Select
            items={INPUT_MODES.map((mode) => ({
              value: mode,
              label: t(`quotationParams.inputModes.${mode}`),
            }))}
            value={values.inputMode}
            onValueChange={(next) =>
              form.set('inputMode', String(next) as QuotationInputMode)
            }
          >
            <SelectTrigger id={id} className='w-full' aria-label={t('quotationParams.fields.inputMode')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className='w-auto max-w-[min(var(--container-sm),var(--available-width))] min-w-(--anchor-width) [&_[data-slot=select-item]>:first-child]:whitespace-normal'>
              {INPUT_MODES.map((mode) => (
                <SelectItem key={mode} value={mode}>
                  {t(`quotationParams.inputModes.${mode}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </FormField>
      <FormField
        name='minValue'
        label={t('quotationParams.fields.minValue')}
        hint={t('quotationParams.fields.rangeHint')}
      >
        {(id, invalid) => (
          <Input
            id={id}
            type='number'
            step='0.0001'
            aria-invalid={invalid}
            value={values.minValue}
            onChange={(event) => form.set('minValue', event.target.value)}
          />
        )}
      </FormField>
      <FormField name='maxValue' label={t('quotationParams.fields.maxValue')}>
        {(id, invalid) => (
          <Input
            id={id}
            type='number'
            step='0.0001'
            aria-invalid={invalid}
            value={values.maxValue}
            onChange={(event) => form.set('maxValue', event.target.value)}
          />
        )}
      </FormField>
    </FormGrid>
  );
}
