import { useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

import { useCodeAvailabilityBlur } from '#components/erp/code-availability';
import {
  CheckRow,
  FormApi,
  FormField,
  FormGrid,
  FormGroupField,
  ReadonlyField,
} from '#components/erp/form-dialog';
import { DateField } from '#components/erp/date-field';
import { Input } from '#components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';
import { Textarea } from '#components/ui/textarea';

import { DICT_TYPES, type DictTypeItem, type Entry } from './client.js';
import { usesProjectFields, usesRate, type EntryFormValues } from './model.js';

const SELECT_CONTENT_CLASS =
  'w-auto max-w-[min(var(--container-sm),var(--available-width))] min-w-(--anchor-width) [&_[data-slot=select-item]>:first-child]:whitespace-normal';

/**
 * 字典取值的表单，新建与编辑共用；分组决定多出来的那几列，码建成后只读。
 * 新建时分组是表单里的必选下拉，税率与项目列跟着当前选择即时切换（R-101 的筛选语义）。
 */
export function EntryFields({
  form,
  entry,
  types = [],
}: {
  readonly form: FormApi<EntryFormValues>;
  /** 传了就是编辑：码与分组画成只读的。 */
  readonly entry?: Entry;
  /** 新建时下拉里的分组，标签由 `/biz-dict/types` 给。 */
  readonly types?: readonly DictTypeItem[];
}): ReactElement {
  const { t } = useTranslation();
  const values = form.values;
  const dictType = entry?.dictType ?? values.dictType;
  // 标签没取到时退回类型码，至少还能选全所有分组，不会只剩一个选项。
  const options: readonly DictTypeItem[] =
    types.length > 0
      ? types
      : DICT_TYPES.map((item) => ({ dictType: item, label: item }));
  const checkCode = useCodeAvailabilityBlur(form, 'code', (code) => ({
    type: 'bizDictEntry',
    code,
    dictType,
  }));
  return (
    <FormGrid>
      {entry ? (
        <ReadonlyField
          label={t('bizDict.form.group')}
          value={entry.dictType}
          className='sm:col-span-2'
        />
      ) : (
        <FormField
          name='dictType'
          label={t('bizDict.form.group')}
          required
          className='sm:col-span-2'
        >
          {(id, invalid) => (
            <Select
              items={options.map((option) => ({
                value: option.dictType,
                label: option.label,
              }))}
              value={values.dictType || null}
              onValueChange={(next) => form.set('dictType', String(next ?? ''))}
            >
              <SelectTrigger
                id={id}
                className='w-full'
                aria-label={t('bizDict.form.group')}
                aria-invalid={invalid}
              >
                <SelectValue placeholder={t('bizDict.form.groupPlaceholder')} />
              </SelectTrigger>
              <SelectContent className={SELECT_CONTENT_CLASS}>
                {options.map((option) => (
                  <SelectItem key={option.dictType} value={option.dictType}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </FormField>
      )}
      {entry ? (
        <ReadonlyField
          label={t('erp.fields.code')}
          value={entry.code}
          className='sm:col-span-2'
        />
      ) : (
        <FormField
          name='code'
          label={t('erp.fields.code')}
          required
          hint={t('bizDict.form.codeHint')}
        >
          {(id, invalid) => (
            <Input
              id={id}
              autoComplete='off'
              aria-invalid={invalid}
              value={values.code}
              onChange={(event) => form.set('code', event.target.value)}
              onBlur={(event) => checkCode(event.target.value)}
            />
          )}
        </FormField>
      )}
      <FormField name='name' label={t('erp.fields.name')} required>
        {(id, invalid) => (
          <Input
            id={id}
            aria-invalid={invalid}
            value={values.name}
            onChange={(event) => form.set('name', event.target.value)}
          />
        )}
      </FormField>
      {usesRate(dictType) ? (
        <FormField name='rate' label={t('bizDict.fields.rate')}>
          {(id, invalid) => (
            <Input
              id={id}
              type='number'
              min={0}
              max={100}
              step='0.01'
              aria-invalid={invalid}
              value={values.rate}
              onChange={(event) => form.set('rate', event.target.value)}
            />
          )}
        </FormField>
      ) : null}
      {usesProjectFields(dictType) ? (
        <>
          <FormField name='startDate' label={t('bizDict.fields.startDate')}>
            {(id, invalid) => (
              <DateField
                id={id}
                invalid={invalid}
                value={values.startDate}
                onChange={(value) => form.set('startDate', value)}
              />
            )}
          </FormField>
          <FormField name='endDate' label={t('bizDict.fields.endDate')}>
            {(id, invalid) => (
              <DateField
                id={id}
                invalid={invalid}
                value={values.endDate}
                onChange={(value) => form.set('endDate', value)}
              />
            )}
          </FormField>
          <FormField
            name='description'
            label={t('bizDict.fields.description')}
            className='sm:col-span-2'
          >
            {(id, invalid) => (
              <Textarea
                id={id}
                rows={2}
                aria-invalid={invalid}
                value={values.description}
                onChange={(event) =>
                  form.set('description', event.target.value)
                }
              />
            )}
          </FormField>
        </>
      ) : null}
      <FormField name='sort' label={t('bizDict.fields.sort')}>
        {(id, invalid) => (
          <Input
            id={id}
            type='number'
            min={0}
            step='1'
            aria-invalid={invalid}
            value={values.sort}
            onChange={(event) => form.set('sort', event.target.value)}
          />
        )}
      </FormField>
      <FormGroupField label={t('bizDict.fields.isDefault')}>
        <CheckRow
          label={t('bizDict.fields.isDefault')}
          checked={values.isDefault}
          onCheckedChange={(checked) => form.set('isDefault', checked)}
        />
      </FormGroupField>
    </FormGrid>
  );
}
