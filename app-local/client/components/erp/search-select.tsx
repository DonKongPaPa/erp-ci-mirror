/**
 * 可搜索档案下拉的共用外壳（批 0 地基的内部件，页面不直接引；五个档案下拉各自包一层）。
 * 用项目内置的 `Combobox` 基元做打字过滤与键盘选择，加载中/加载失败/空态都在浮层里给提示，
 * 失败时可重试；清空按钮回传空串。所有文案由调用方传入，控件内不调用 `t()`。
 */
import { XIcon } from 'lucide-react';
import { useMemo } from 'react';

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

export interface SearchChoice {
  /** 对外回传的标识。 */
  readonly value: string;
  /** 选项与触发按钮上显示的文字。 */
  readonly label: string;
  /** 打字时匹配的字符串，通常把编码、名称、规格拼在一起。 */
  readonly search: string;
}

/** 各页从自己的 locale 里取好传进来；控件本身不含硬编码文案。 */
export interface SearchSelectLabels {
  /** 无障碍名称。 */
  readonly ariaLabel: string;
  /** 空值时的「全部 / 请选择」。 */
  readonly placeholder: string;
  readonly searchLabel: string;
  readonly emptyLabel: string;
  readonly loadingLabel: string;
  readonly errorLabel: string;
  readonly retryLabel: string;
  readonly clearLabel: string;
}

/** 五个档案下拉共用的对外接口：回传标识字符串，文案由 `labels` 统一传入。 */
export interface ArchiveSelectProps {
  readonly id?: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly disabled?: boolean;
  readonly required?: boolean;
  readonly error?: string;
  readonly labels: SearchSelectLabels;
  readonly className?: string;
}

export interface SearchSelectProps {
  readonly id?: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly choices: readonly SearchChoice[];
  readonly loading: boolean;
  readonly loadError: unknown;
  readonly onRetry?: () => void;
  readonly disabled?: boolean;
  readonly required?: boolean;
  readonly validationError?: string;
  readonly labels: SearchSelectLabels;
  readonly className?: string;
}

export function SearchSelect({
  id,
  value,
  onChange,
  choices,
  loading,
  loadError,
  onRetry,
  disabled,
  required,
  validationError,
  labels: {
    ariaLabel,
    placeholder,
    searchLabel,
    emptyLabel,
    loadingLabel,
    errorLabel,
    retryLabel,
    clearLabel,
  },
  className,
}: SearchSelectProps) {
  const byValue = useMemo(
    () => new Map(choices.map((choice) => [choice.value, choice])),
    [choices],
  );
  const items = useMemo(() => choices.map((choice) => choice.value), [choices]);
  const selected = byValue.get(value);
  const itemLabel = (itemValue: string): string =>
    byValue.get(itemValue)?.search ?? itemValue;
  const invalid = Boolean(validationError) || loadError !== undefined;

  return (
    <div className='flex min-w-0 flex-col gap-1'>
      <div className='flex min-w-0 items-center gap-1'>
        <Combobox
          items={items}
          itemToStringLabel={itemLabel}
          value={value || null}
          disabled={disabled}
          onValueChange={(next) => onChange(next === null ? '' : String(next))}
        >
          <ComboboxTrigger
            id={id}
            aria-label={ariaLabel}
            aria-required={required || undefined}
            aria-invalid={invalid || undefined}
            render={
              <Button
                variant='outline'
                className={cn(
                  'min-w-0 flex-1 justify-between font-normal',
                  className,
                )}
              />
            }
          >
            <span className='min-w-0 truncate' title={selected?.label}>
              {selected?.label ?? placeholder}
            </span>
          </ComboboxTrigger>
          <ComboboxContent>
            <ComboboxInput
              aria-label={searchLabel}
              placeholder={searchLabel}
              showTrigger={false}
            />
            {loading ? (
              <div
                role='status'
                className='px-2 py-1.5 text-sm text-muted-foreground'
              >
                {loadingLabel}
              </div>
            ) : null}
            {loadError !== undefined ? (
              <div
                role='alert'
                className='flex items-center gap-2 px-2 py-1.5 text-sm text-destructive'
              >
                <span>{errorLabel}</span>
                {onRetry ? (
                  <Button type='button' variant='ghost' size='sm' onClick={onRetry}>
                    {retryLabel}
                  </Button>
                ) : null}
              </div>
            ) : null}
            {!loading && loadError === undefined ? (
              <ComboboxList>
                {(itemValue: string) => (
                  <ComboboxItem key={itemValue} value={itemValue}>
                    <span className='min-w-0 whitespace-normal break-words'>
                      {byValue.get(itemValue)?.label ?? itemValue}
                    </span>
                  </ComboboxItem>
                )}
              </ComboboxList>
            ) : null}
            <ComboboxEmpty>{emptyLabel}</ComboboxEmpty>
          </ComboboxContent>
        </Combobox>
        {value !== '' && !disabled ? (
          <Button
            type='button'
            variant='ghost'
            size='icon-sm'
            aria-label={clearLabel}
            onClick={() => onChange('')}
          >
            <XIcon aria-hidden='true' className='size-4' />
          </Button>
        ) : null}
      </div>
      {validationError ? (
        <p role='alert' className='text-sm text-destructive'>
          {validationError}
        </p>
      ) : null}
    </div>
  );
}
