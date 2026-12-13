import { useTranslation } from '@nocobase/i18n/client';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useId, type ReactElement } from 'react';

import {
  FormField,
  FormGrid,
  type FormApi,
} from '#components/erp/form-dialog';
import { Button } from '#components/ui/button';
import { Checkbox } from '#components/ui/checkbox';
import { Input } from '#components/ui/input';
import { Label } from '#components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';
import {
  labelFieldTitle,
  type LabelFieldKey,
  type LabelFontSize,
} from '#lib/label-templates';

import {
  ALL_LABEL_FIELDS,
  ALL_LABEL_FONTS,
  moveField,
  toggleField,
  type LabelTemplateFormValues,
} from './model.js';

/** 新建与编辑共用：名称、宽高、字号、默认位，以及六个字段的勾选与顺序。 */
export function LabelTemplateFields({
  form,
}: {
  readonly form: FormApi<LabelTemplateFormValues>;
}): ReactElement {
  const { t } = useTranslation();
  const groupId = useId();
  return (
    <FormGrid>
      <FormField name='name' label={t('labelTemplates.form.name')} required className='sm:col-span-2'>
        {(id, invalid) => (
          <Input
            id={id}
            autoComplete='off'
            aria-invalid={invalid}
            value={form.values.name}
            onChange={(event) => form.set('name', event.target.value)}
          />
        )}
      </FormField>
      <FormField name='width' label={t('labelTemplates.form.width')} required>
        {(id, invalid) => (
          <Input
            id={id}
            type='number'
            min={10}
            max={300}
            step={0.1}
            aria-invalid={invalid}
            value={form.values.width}
            onChange={(event) => form.set('width', event.target.value)}
          />
        )}
      </FormField>
      <FormField name='height' label={t('labelTemplates.form.height')} required>
        {(id, invalid) => (
          <Input
            id={id}
            type='number'
            min={10}
            max={300}
            step={0.1}
            aria-invalid={invalid}
            value={form.values.height}
            onChange={(event) => form.set('height', event.target.value)}
          />
        )}
      </FormField>
      <FormField name='fontSize' label={t('labelTemplates.form.fontSize')}>
        {(id) => (
          <Select
            items={ALL_LABEL_FONTS.map((font) => ({
              value: font,
              label: t(`labelTemplates.fontSizeValue.${font}`),
            }))}
            value={form.values.fontSize}
            onValueChange={(value) => form.set('fontSize', value as LabelFontSize)}
          >
            <SelectTrigger id={id} className='w-full' aria-label={t('labelTemplates.form.fontSize')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className='w-auto max-w-[min(var(--container-sm),var(--available-width))] min-w-(--anchor-width) [&_[data-slot=select-item]>:first-child]:whitespace-normal'>
              {ALL_LABEL_FONTS.map((font) => (
                <SelectItem key={font} value={font}>
                  {t(`labelTemplates.fontSizeValue.${font}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </FormField>
      <div className='flex items-center gap-2 sm:col-span-2'>
        <Checkbox
          id={`${groupId}-default`}
          checked={form.values.isDefault}
          onCheckedChange={(checked) => form.set('isDefault', checked === true)}
        />
        <Label htmlFor={`${groupId}-default`}>{t('labelTemplates.default')}</Label>
      </div>

      <div className='flex flex-col gap-2 sm:col-span-2'>
        <span className='text-sm font-medium'>{t('labelTemplates.form.fields')}</span>
        <p className='text-xs text-muted-foreground'>{t('labelTemplates.form.fieldsHint')}</p>
        {ALL_LABEL_FIELDS.map((field: LabelFieldKey) => {
          const index = form.values.fields.indexOf(field);
          const title = labelFieldTitle(field, t);
          return (
            <div key={field} className='flex min-w-0 items-center gap-2'>
              <Checkbox
                id={`${groupId}-${field}`}
                checked={index >= 0}
                onCheckedChange={(checked) =>
                  form.set('fields', toggleField(form.values.fields, field, checked === true))
                }
              />
              <Label htmlFor={`${groupId}-${field}`} className='font-normal'>
                {title}
              </Label>
              {index >= 0 ? (
                <div className='ml-auto flex items-center gap-1'>
                  <Button
                    type='button'
                    variant='ghost'
                    size='icon-sm'
                    aria-label={t('labelTemplates.form.moveUp', { field: title })}
                    disabled={index === 0}
                    onClick={() =>
                      form.set('fields', moveField(form.values.fields, field, -1))
                    }
                  >
                    <ArrowUp />
                  </Button>
                  <Button
                    type='button'
                    variant='ghost'
                    size='icon-sm'
                    aria-label={t('labelTemplates.form.moveDown', { field: title })}
                    disabled={index === form.values.fields.length - 1}
                    onClick={() =>
                      form.set('fields', moveField(form.values.fields, field, 1))
                    }
                  >
                    <ArrowDown />
                  </Button>
                </div>
              ) : null}
            </div>
          );
        })}
        {form.errors.fields === undefined ? null : (
          <p role='alert' className='text-sm text-destructive'>
            {form.errors.fields}
          </p>
        )}
      </div>
    </FormGrid>
  );
}
