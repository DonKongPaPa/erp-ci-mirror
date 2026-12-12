import { useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

import {
  FormField,
  FormGrid,
  ReadonlyField,
  type FormApi,
} from '#components/erp/form-dialog';
import { Input } from '#components/ui/input';

import type { FlowStage } from './client.js';
import type { StageFormValues } from './model.js';

/** 新建与编辑共用的三个字段；编码建成后只读，与服务端只改 name/sort/status 对齐。 */
export function StageFields({
  form,
  entry,
}: {
  readonly form: FormApi<StageFormValues>;
  readonly entry?: FlowStage;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <FormGrid>
      {entry ? (
        <ReadonlyField
          label={t('salesFlowStages.fields.code')}
          value={entry.code}
          className='sm:col-span-2'
        />
      ) : (
        <FormField
          name='code'
          label={t('salesFlowStages.fields.code')}
          required
          className='sm:col-span-2'
        >
          {(id, invalid) => (
            <Input
              id={id}
              autoComplete='off'
              aria-invalid={invalid}
              value={form.values.code}
              onChange={(event) => form.set('code', event.target.value)}
            />
          )}
        </FormField>
      )}
      <FormField
        name='name'
        label={t('salesFlowStages.fields.name')}
        required
      >
        {(id, invalid) => (
          <Input
            id={id}
            aria-invalid={invalid}
            value={form.values.name}
            onChange={(event) => form.set('name', event.target.value)}
          />
        )}
      </FormField>
      <FormField name='sort' label={t('salesFlowStages.fields.sort')}>
        {(id, invalid) => (
          <Input
            id={id}
            type='number'
            min={0}
            max={1000}
            step={1}
            aria-invalid={invalid}
            value={form.values.sort}
            onChange={(event) => form.set('sort', event.target.value)}
          />
        )}
      </FormField>
    </FormGrid>
  );
}
