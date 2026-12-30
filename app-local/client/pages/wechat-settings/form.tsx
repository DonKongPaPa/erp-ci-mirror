import { useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

import {
  FormApi,
  FormField,
  FormGrid,
  ReadonlyField,
} from '#components/erp/form-dialog';
import { Input } from '#components/ui/input';
import { Textarea } from '#components/ui/textarea';

import type { WechatGroupFormValues } from './model.js';

/** 新增与修改共用同一组字段；编辑时群 id 只读，不可改。 */
export function WechatGroupFormFields({
  form,
  mode,
}: {
  readonly form: FormApi<WechatGroupFormValues>;
  readonly mode: 'new' | 'edit';
}): ReactElement {
  const { t } = useTranslation();
  const values = form.values;
  return (
    <FormGrid>
      {mode === 'edit' ? (
        <ReadonlyField
          label={t('wechatSettings.form.groupExternalId')}
          value={values.groupExternalId}
        />
      ) : (
        <FormField
          name='groupExternalId'
          label={t('wechatSettings.form.groupExternalId')}
          required
          hint={t('wechatSettings.form.groupExternalIdHint')}
        >
          {(id, invalid, describedBy) => (
            <Input
              id={id}
              value={values.groupExternalId}
              autoComplete='off'
              maxLength={128}
              aria-invalid={invalid}
              aria-describedby={describedBy}
              onChange={(event) =>
                form.set('groupExternalId', event.target.value)
              }
            />
          )}
        </FormField>
      )}
      <FormField
        name='customerName'
        label={t('wechatSettings.form.customerName')}
        required
      >
        {(id, invalid, describedBy) => (
          <Input
            id={id}
            value={values.customerName}
            autoComplete='off'
            maxLength={128}
            aria-invalid={invalid}
            aria-describedby={describedBy}
            onChange={(event) => form.set('customerName', event.target.value)}
          />
        )}
      </FormField>
      <FormField
        name='note'
        label={t('wechatSettings.form.note')}
        hint={t('wechatSettings.form.noteHint')}
        className='sm:col-span-2'
      >
        {(id, invalid, describedBy) => (
          <Textarea
            id={id}
            value={values.note}
            rows={3}
            maxLength={2000}
            aria-invalid={invalid}
            aria-describedby={describedBy}
            onChange={(event) => form.set('note', event.target.value)}
          />
        )}
      </FormField>
    </FormGrid>
  );
}
