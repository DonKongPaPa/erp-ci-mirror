/**
 * 人员搜索下拉（批 0 地基）。只列标识、姓名与部门名称，用 `usePersonOptions` 读收窄的
 * `GET /person-options`（只回 userId、name、部门摘要；不回邮箱、手机号、工号）。
 *
 * R028-02 起改成「先输入、再搜索」：打开下拉先显示提示，输入 250–300 毫秒后才带 q
 * 取一页；不再一次性拉名单。选项显示「姓名 · 部门名称」。
 *
 * 用法：
 *   <PersonSelect value={userId} onChange={setUserId}
 *     selected={{ userId, name, departmentName }}
 *     labels={personSelectLabels(t, ariaLabel)}
 *     error={errors.userId} />
 * `labels` 由调用页从自己的 locale 里取；清空回传空串。`enabled` 为假时不取选项。
 */
import { useMemo, useState, type ReactElement } from 'react';

import { useTranslation } from '@nocobase/i18n/client';

import { cn } from 'cn';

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

import { ArchivePickerFilter } from './filter-panel.js';
import {
  personOptionLabel,
  usePersonOptions,
  type PersonOption,
} from './options.js';
import { personSelectLabels } from './select-labels.js';
import {
  SearchSelect,
  type ArchiveSelectProps,
  type SearchChoice,
  type SearchSelectLabels,
} from './search-select.js';

/** 已选人的最小摘要：编辑既有单据时用它回显，不为此发不带 q 的请求。 */
export interface SelectedPerson {
  readonly userId: string;
  readonly name: string | null;
  readonly departmentName?: string | null;
}

function selectedRow(person: SelectedPerson): PersonOption {
  return {
    userId: person.userId,
    name: person.name ?? person.userId,
    departmentId: null,
    departmentName: person.departmentName ?? null,
  };
}

export interface PersonSelectProps extends ArchiveSelectProps {
  /** 默认取数；页面确认不需要人员名单时传 false，一次请求都不发。 */
  readonly enabled?: boolean;
  /** 已选的人：单据行/详情里自带的姓名（有部门名称一并带），用于回显。 */
  readonly selected?: SelectedPerson | null;
}

export function PersonSelect({
  error: validationError,
  enabled = true,
  selected,
  value,
  onChange,
  ...props
}: PersonSelectProps): ReactElement {
  const [term, setTerm] = useState('');
  // 刚选中、但已不在本次搜索结果里的人：留下姓名与部门，避免触发器画成裸标识。
  const [picked, setPicked] = useState<PersonOption | null>(null);
  const { items, error, loading, reload } = usePersonOptions(enabled, term);
  const rows = useMemo<PersonOption[]>(() => {
    const merged: PersonOption[] = [...(items ?? [])];
    if (
      selected !== null &&
      selected !== undefined &&
      !merged.some((row) => row.userId === selected.userId)
    ) {
      merged.unshift(selectedRow(selected));
    }
    if (
      picked !== null &&
      picked.userId === value &&
      !merged.some((row) => row.userId === picked.userId)
    ) {
      merged.unshift(picked);
    }
    const seen = new Set<string>();
    return merged.filter((row) => {
      if (seen.has(row.userId)) return false;
      seen.add(row.userId);
      return true;
    });
  }, [items, selected, picked, value]);
  const choices = useMemo<SearchChoice[]>(
    () =>
      rows.map((row) => ({
        value: row.userId,
        label: personOptionLabel(row),
        search: personOptionLabel(row),
      })),
    [rows],
  );
  return (
    <SearchSelect
      {...props}
      value={value}
      onChange={(next) => {
        setPicked(
          next === ''
            ? null
            : (rows.find((row) => row.userId === next) ?? null),
        );
        onChange(next);
      }}
      validationError={validationError}
      choices={choices}
      loading={loading || (term.trim() !== '' && (items ?? []).length === 0)}
      loadError={error}
      onRetry={reload}
      onSearch={setTerm}
    />
  );
}

/**
 * 筛选面板里的选人：控件换成 ArchivePicker，人员仍走收窄的 `person-options`
 * （先输入再搜索，不回邮箱、手机号与工号）；已选的人由 `selected` 回显姓名。
 */
export function PersonPickerFilter({
  id = 'person-picker',
  label,
  values,
  unit,
  onChange,
  enabled = true,
  selected = [],
}: {
  readonly id?: string;
  readonly label: string;
  readonly values: readonly string[];
  readonly unit: string;
  readonly onChange: (values: readonly string[]) => void;
  readonly enabled?: boolean;
  readonly selected?: readonly SelectedPerson[];
}): ReactElement {
  const [term, setTerm] = useState('');
  const { items } = usePersonOptions(enabled, term);
  const choices = useMemo<SearchChoice[]>(() => {
    const rows = new Map<string, PersonOption>();
    for (const person of selected) {
      rows.set(person.userId, selectedRow(person));
    }
    for (const row of items ?? []) rows.set(row.userId, row);
    return [...rows.values()].map((row) => {
      const text = personOptionLabel(row);
      return { value: row.userId, label: text, search: text };
    });
  }, [items, selected]);
  return (
    <ArchivePickerFilter
      id={id}
      label={label}
      values={values}
      choices={choices}
      unit={unit}
      onChange={onChange}
      onSearch={setTerm}
    />
  );
}

/** 筛选栏里的选人：与 `SelectFilter` 同版式，清空按钮回传空串。 */
export function PersonSelectFilter({
  label,
  value,
  onChange,
  enabled = true,
  selected,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly enabled?: boolean;
  readonly selected?: SelectedPerson | null;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <div className='flex w-48 flex-col gap-1.5'>
      <span className='text-sm font-medium'>{label}</span>
      <PersonSelect
        value={value}
        onChange={onChange}
        enabled={enabled}
        selected={selected}
        labels={personSelectLabels(t, label)}
      />
    </div>
  );
}

export interface PersonMultiSelectProps {
  readonly id?: string;
  readonly value: readonly string[];
  readonly onChange: (next: readonly string[]) => void;
  /** 已选人的摘要（姓名与部门），用于回显；新选中的人由 `onPick` 带回来。 */
  readonly selected: readonly SelectedPerson[];
  readonly onPick: (person: PersonOption) => void;
  readonly enabled?: boolean;
  readonly labels: SearchSelectLabels;
  readonly disabled?: boolean;
  readonly className?: string;
}

/**
 * 多选版人员搜索：与 `SearchSelect` 同一套 Combobox 基元与浮层三态，
 * 只是值是多个人、选项来自服务端搜索。收件人、业绩目标这类「会增长」的字段用它。
 */
export function PersonMultiSelect({
  id,
  value,
  onChange,
  selected,
  onPick,
  enabled = true,
  labels: {
    ariaLabel,
    placeholder,
    searchLabel,
    emptyLabel,
    loadingLabel,
    errorLabel,
    retryLabel,
    clearLabel,
    searchPrompt,
  },
  disabled,
  className,
}: PersonMultiSelectProps): ReactElement {
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState(false);
  const { items, error, loading, reload } = usePersonOptions(enabled, term);
  const rows = useMemo<PersonOption[]>(() => {
    const merged: PersonOption[] = [...(items ?? [])];
    for (const person of selected) {
      if (!merged.some((row) => row.userId === person.userId)) {
        merged.push(selectedRow(person));
      }
    }
    return merged;
  }, [items, selected]);
  const byValue = useMemo(
    () => new Map(rows.map((row) => [row.userId, row])),
    [rows],
  );
  const summary =
    value.length === 0
      ? ''
      : value
          .map((userId) => {
            const person = byValue.get(userId);
            return person === undefined ? userId : personOptionLabel(person);
          })
          .join(', ');
  const ready = term.trim() !== '' || !enabled;
  return (
    <div className='flex min-w-0 flex-col gap-1'>
      <Combobox
        items={rows.map((row) => row.userId)}
        filter={null}
        itemToStringLabel={(userId) => {
          const person = byValue.get(String(userId));
          return person === undefined
            ? String(userId)
            : personOptionLabel(person);
        }}
        multiple
        value={[...value]}
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setTerm('');
        }}
        onInputValueChange={(next, details) => {
          if (
            details.reason !== 'input-change' &&
            details.reason !== 'input-clear'
          ) {
            return;
          }
          setTerm(typeof next === 'string' ? next : '');
        }}
        disabled={disabled || !enabled}
        onValueChange={(next) => {
          const ids = Array.isArray(next) ? next.map(String) : [];
          for (const userId of ids) {
            if (value.includes(userId)) continue;
            const person = byValue.get(userId);
            if (person !== undefined) onPick(person);
          }
          onChange(ids);
        }}
      >
        <ComboboxTrigger
          id={id}
          aria-label={ariaLabel}
          render={
            <Button
              variant='outline'
              className={cn('w-full justify-between font-normal', className)}
            />
          }
        >
          <span className='min-w-0 truncate' title={summary}>
            {summary === '' ? placeholder : summary}
          </span>
        </ComboboxTrigger>
        {/* 与 SearchSelect 同一处修复：面板下限不超过可用宽度（R028-02 尾巴 A）。 */}
        <ComboboxContent className='min-w-[min(calc(var(--anchor-width)+--spacing(7)),var(--available-width))]'>
          <ComboboxInput
            aria-label={searchLabel}
            placeholder={searchLabel}
            showTrigger={false}
          />
          {!ready && searchPrompt !== undefined ? (
            <div
              role='status'
              className='px-2 py-1.5 text-sm text-muted-foreground'
            >
              {searchPrompt}
            </div>
          ) : null}
          {ready && loading ? (
            <div
              role='status'
              className='px-2 py-1.5 text-sm text-muted-foreground'
            >
              {loadingLabel}
            </div>
          ) : null}
          {ready && error !== undefined ? (
            <div
              role='alert'
              className='flex items-center gap-2 px-2 py-1.5 text-sm text-destructive'
            >
              <span>{errorLabel}</span>
              <Button type='button' variant='ghost' size='sm' onClick={reload}>
                {retryLabel}
              </Button>
            </div>
          ) : null}
          {ready && !loading && error === undefined ? (
            <ComboboxList>
              {(userId: string) => {
                const person = byValue.get(userId);
                return (
                  <ComboboxItem key={userId} value={userId}>
                    <span className='min-w-0 whitespace-normal break-words'>
                      {person === undefined
                        ? userId
                        : personOptionLabel(person)}
                    </span>
                  </ComboboxItem>
                );
              }}
            </ComboboxList>
          ) : null}
          {ready ? <ComboboxEmpty>{emptyLabel}</ComboboxEmpty> : null}
        </ComboboxContent>
      </Combobox>
      {value.length > 0 && !disabled ? (
        <div className='flex justify-end'>
          <Button
            type='button'
            variant='ghost'
            size='sm'
            aria-label={clearLabel}
            onClick={() => onChange([])}
          >
            {clearLabel}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
