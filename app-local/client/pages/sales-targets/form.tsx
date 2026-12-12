import { useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

import {
  FormField,
  FormGrid,
  ReadonlyField,
  type FormApi,
} from '#components/erp/form-dialog';
import { AmountField } from '#components/erp/amount-field';
import { NumberField } from '#components/erp/number-field';
import {
  usePersonOptions,
  type PersonOption,
} from '#components/erp/options';
import { Button } from '#components/ui/button';
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from '#components/ui/combobox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';
import { Alert, AlertDescription } from '#components/ui/alert';

import type { TargetMetric } from './client.js';
import {
  MONTHS,
  allocateEvenly,
  blankMonths,
  metricPrecision,
  quarterSum,
  sumMonths,
  type TargetFormValues,
} from './model.js';

/** 考核人员多选：只在有 bizOptions.view 时取名单；只显示姓名与部门，不读邮箱手机号。 */
function PersonMultiSelect({
  id,
  label,
  value,
  onChange,
  enabled,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: readonly string[];
  readonly onChange: (next: readonly string[]) => void;
  readonly enabled: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const { items, error, loading, reload } = usePersonOptions(enabled);
  const people = items ?? [];
  const byValue = new Map(
    people.map((person) => [person.userId, personLabel(people, person.userId)]),
  );
  const summary = value.map((userId) => byValue.get(userId) ?? userId).join(', ');
  return (
    <div className='flex min-w-0 flex-col gap-1'>
      <Combobox
        items={people.map((person) => person.userId)}
        itemToStringLabel={(userId) => byValue.get(String(userId)) ?? String(userId)}
        multiple
        value={[...value]}
        disabled={!enabled}
        onValueChange={(next) => {
          const selected = Array.isArray(next) ? next.map(String) : [];
          onChange(selected);
        }}
      >
        <ComboboxTrigger
          id={id}
          aria-label={label}
          render={
            <Button
              variant='outline'
              className='w-full justify-start font-normal'
            />
          }
        >
          <span className='min-w-0 truncate' title={summary}>
            {summary === '' ? t('salesTargets.form.peoplePlaceholder') : summary}
          </span>
        </ComboboxTrigger>
        <ComboboxContent>
          <ComboboxInput
            aria-label={t('salesTargets.form.peopleSearch')}
            placeholder={t('salesTargets.form.peopleSearch')}
            showTrigger={false}
          />
          <ComboboxList>
            {(item: string) => (
              <ComboboxItem key={item} value={item}>
                {byValue.get(item) ?? item}
              </ComboboxItem>
            )}
          </ComboboxList>
          <ComboboxEmpty>
            {loading
              ? t('salesTargets.form.peopleLoading')
              : error
                ? t('salesTargets.form.peopleError')
                : t('salesTargets.form.peopleEmpty')}
          </ComboboxEmpty>
        </ComboboxContent>
      </Combobox>
      {error ? (
        <Button type='button' variant='link' size='sm' onClick={reload}>
          {t('salesTargets.form.peopleRetry')}
        </Button>
      ) : null}
    </div>
  );
}

function personLabel(people: readonly PersonOption[], userId: string): string {
  const person = people.find((candidate) => candidate.userId === userId);
  if (person === undefined) return userId;
  return person.departmentName === null
    ? person.name
    : `${person.name} · ${person.departmentName}`;
}

/** 新建业绩目标的字段；平均分配只改 12 个月，季度与全年由这 12 个值求和显示。 */
export function TargetFields({
  form,
  peopleEnabled,
  lockedUser,
  lockedYear,
  lockedMetric,
}: {
  readonly form: FormApi<TargetFormValues>;
  readonly peopleEnabled: boolean;
  /** 非 viewAll 的新建与编辑：考核人员固定，只显示姓名。 */
  readonly lockedUser?: { readonly userId: string; readonly name: string };
  /** 编辑：年份固定。 */
  readonly lockedYear?: string;
  /** 编辑：指标由既有目标决定，只读。 */
  readonly lockedMetric?: TargetMetric;
}): ReactElement {
  const { t } = useTranslation();
  const precision = metricPrecision(form.values.metric);
  return (
    <div className='flex flex-col gap-4'>
      {peopleEnabled || lockedUser !== undefined ? null : (
        <Alert variant='destructive'>
          <AlertDescription>{t('salesTargets.form.peopleUnavailable')}</AlertDescription>
        </Alert>
      )}
      <FormGrid>
        {lockedUser === undefined ? (
          <FormField
            name='users'
            label={t('salesTargets.form.people')}
            required
            className='sm:col-span-2'
          >
            {(id) => (
              <PersonMultiSelect
                id={id}
                label={t('salesTargets.form.people')}
                value={form.values.userIds}
                onChange={(next) => form.set('userIds', next)}
                enabled={peopleEnabled}
              />
            )}
          </FormField>
        ) : (
          <ReadonlyField
            label={t('salesTargets.form.people')}
            value={lockedUser.name}
            className='sm:col-span-2'
          />
        )}
        {lockedMetric === undefined ? (
          <FormField name='metric' label={t('salesTargets.form.metric')} required>
            {(id) => (
              <Select
                items={[
                  { value: 'amount', label: t('salesTargets.metric.amount') },
                  { value: 'qty', label: t('salesTargets.metric.qty') },
                ]}
                value={form.values.metric}
                onValueChange={(next) => {
                  const metric = String(next) === 'qty' ? 'qty' : 'amount';
                  form.set('metric', metric);
                  form.set('months', blankMonths(metricPrecision(metric)));
                }}
              >
                <SelectTrigger id={id} aria-label={t('salesTargets.form.metric')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='amount'>{t('salesTargets.metric.amount')}</SelectItem>
                  <SelectItem value='qty'>{t('salesTargets.metric.qty')}</SelectItem>
                </SelectContent>
              </Select>
            )}
          </FormField>
        ) : (
          <ReadonlyField
            label={t('salesTargets.form.metric')}
            value={t(`salesTargets.metric.${lockedMetric}`)}
          />
        )}
        {lockedYear === undefined ? (
          <FormField name='year' label={t('salesTargets.form.year')} required>
            {(id) => (
              <NumberField
                id={id}
                label={t('salesTargets.form.year')}
                value={form.values.year}
                onChange={(value) => form.set('year', value)}
                min={2000}
                max={2100}
                step={1}
                precision={0}
                required
              />
            )}
          </FormField>
        ) : (
          <ReadonlyField label={t('salesTargets.form.year')} value={lockedYear} />
        )}
        <FormField name='annual' label={t('salesTargets.form.annual')} required>
          {(id) =>
            form.values.metric === 'qty' ? (
              <NumberField
                id={id}
                label={t('salesTargets.form.annual')}
                value={form.values.annual}
                onChange={(value) => form.set('annual', value)}
                min={0}
                precision={4}
                required
              />
            ) : (
              <AmountField
                id={id}
                label={t('salesTargets.form.annual')}
                value={form.values.annual}
                onChange={(value) => form.set('annual', value)}
                min={0}
                required
              />
            )
          }
        </FormField>
      </FormGrid>
      <div className='flex flex-wrap items-center gap-2'>
        <Button
          type='button'
          variant='outline'
          onClick={() =>
            form.set('months', allocateEvenly(form.values.annual, precision))
          }
        >
          {t('salesTargets.form.distribute')}
        </Button>
        <span className='text-sm text-muted-foreground'>
          {t('salesTargets.form.sum', {
            total: sumMonths(form.values.months, precision),
          })}
        </span>
      </div>
      {form.errors.months ? (
        <p role='alert' className='text-sm text-destructive'>
          {form.errors.months}
        </p>
      ) : null}
      <div className='grid gap-3 sm:grid-cols-3'>
        {MONTHS.map((month, index) => (
          <FormField
            key={month}
            name={`month-${index}`}
            label={t('salesTargets.form.month', { month })}
          >
            {(id) =>
              form.values.metric === 'qty' ? (
                <NumberField
                  id={id}
                  label={t('salesTargets.form.month', { month })}
                  value={form.values.months[index] ?? '0'}
                  onChange={(value) => setMonth(form, index, value)}
                  min={0}
                  precision={4}
                />
              ) : (
                <AmountField
                  id={id}
                  label={t('salesTargets.form.month', { month })}
                  value={form.values.months[index] ?? '0'}
                  onChange={(value) => setMonth(form, index, value)}
                  min={0}
                />
              )
            }
          </FormField>
        ))}
      </div>
      <div className='grid gap-3 sm:grid-cols-4'>
        {[1, 2, 3, 4].map((quarter) => (
          <ReadonlyField
            key={quarter}
            label={t('salesTargets.form.quarter', { quarter })}
            value={quarterSum(form.values.months, quarter, precision)}
          />
        ))}
      </div>
    </div>
  );
}

function setMonth(
  form: FormApi<TargetFormValues>,
  index: number,
  value: string,
): void {
  const next = form.values.months.map((month, at) => (at === index ? value : month));
  form.set('months', next);
}
