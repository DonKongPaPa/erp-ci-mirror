'use client';

import { useTranslation } from '@nocobase/i18n/client';
import { ClockIcon } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from 'react';

import { Button } from '#components/ui/button';
import { Field, FieldError, FieldLabel } from '#components/ui/field';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '#components/ui/input-group';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '#components/ui/popover';
import { cn } from 'cn';

const HHMM = /^(\d{1,2}):(\d{1,2})$/u;
const NARROW_VIEWPORT = '(max-width: 767px)';
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const MINUTES = Array.from({ length: 60 }, (_, minute) => minute);

// 与 date-picker 的窄屏判断同一个口径：弹层在视口右侧打开时贴住触发按钮的右边缘。
function narrowMedia(): MediaQueryList | undefined {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function'
    ? window.matchMedia(NARROW_VIEWPORT)
    : undefined;
}

function useNarrowViewport(): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    const media = narrowMedia();
    if (typeof media?.addEventListener !== 'function') return () => {};
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return useSyncExternalStore(
    subscribe,
    () => narrowMedia()?.matches === true,
    () => false,
  );
}

/**
 * 归一化手打的时间（D-103）：时与分各 1–2 位（`9:5`、`9:05`、`09:5`）补零成
 * `HH:MM`；写法对不上、时超过 23、分超过 59 返回 `undefined`。
 */
export function normalizeTimeInput(text: string): string | undefined {
  const match = HHMM.exec(text.trim());
  if (!match) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return undefined;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/** 弹层里的一列：取值 0 起连续，选中项高亮并滚进可视区。 */
function TimeColumn({
  label,
  values,
  selected,
  onSelect,
}: {
  readonly label: string;
  readonly values: readonly number[];
  readonly selected: number | undefined;
  readonly onSelect: (value: number) => void;
}): ReactElement {
  const listRef = useRef<HTMLDivElement | null>(null);
  // 打开或改选后把选中项滚进可视区。滚两次动画帧再滚：弹层挂载时还没定位，
  // 立刻滚会在坐标落定前算「无需滚动」，选中项留在可视区外。jsdom 没有
  // scrollIntoView / requestAnimationFrame 时直接滚或跳过。
  useEffect(() => {
    const scroll = (): void => {
      const selectedEl = listRef.current?.querySelector('[aria-selected="true"]');
      if (selectedEl && typeof selectedEl.scrollIntoView === 'function') {
        selectedEl.scrollIntoView({ block: 'nearest' });
      }
    };
    if (typeof requestAnimationFrame !== 'function') {
      scroll();
      return;
    }
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(scroll);
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [selected]);
  return (
    <div
      ref={listRef}
      role='listbox'
      aria-label={label}
      className='max-h-48 min-w-14 overflow-y-auto'
    >
      {values.map((value) => {
        const isSelected = selected === value;
        return (
          <button
            key={value}
            type='button'
            role='option'
            aria-selected={isSelected}
            className={cn(
              'block w-full rounded-md px-2 py-1 text-left text-sm tabular-nums hover:bg-accent',
              isSelected && 'bg-accent',
            )}
            onClick={() => onSelect(value)}
          >
            {String(value).padStart(2, '0')}
          </button>
        );
      })}
    </div>
  );
}

/**
 * 应用级时间字段（D-103）：可打字的文本框 + 时/分两列弹层，两者都产出 `HH:MM`
 * 字符串。弹层与按钮形态照 date-picker；与 DatePicker 不同，打字过程不逐键回传
 * （`9:0` 已是合法时间，逐键回传会把在打的「9:05」冲成「09:005」），失焦或回车才提交。
 *
 * 传了 `label` 或 `error` 时自带 Field 外壳（标签、必填星号、错误提示）；
 * 只传 `ariaLabel` / `testId` 时只出裸控件，给外层已有 `Field` 或 `label` 的表单用。
 */
export function TimeField({
  id,
  label,
  value,
  onChange,
  required = false,
  disabled = false,
  error,
  invalid = false,
  ariaLabel,
  className,
  inputClassName,
  testId,
}: {
  readonly id?: string;
  readonly label?: ReactNode;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly required?: boolean;
  readonly disabled?: boolean;
  readonly error?: string;
  /** 外层表单已有错误提示时，只标 aria-invalid，不在这里重复渲染错误文字。 */
  readonly invalid?: boolean;
  readonly ariaLabel?: string;
  readonly className?: string;
  readonly inputClassName?: string;
  readonly testId?: string;
}): ReactElement {
  const { t } = useTranslation();
  const narrow = useNarrowViewport();
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  const errorId = `${fieldId}-error`;
  const [text, setText] = useState(value);
  const [typingError, setTypingError] = useState<string | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [syncedValue, setSyncedValue] = useState(value);

  // 表单重置等外部改动按新值重画；渲染期调整本地态，不留输入残留。
  if (syncedValue !== value) {
    setSyncedValue(value);
    setText(value);
    setTypingError(undefined);
  }

  const selected = normalizeTimeInput(value);
  const selectedHour =
    selected === undefined ? undefined : Number(selected.slice(0, 2));
  const selectedMinute =
    selected === undefined ? undefined : Number(selected.slice(3, 5));

  const shownError = error ?? typingError;
  const handleChange = (raw: string): void => {
    setText(raw);
    // 打字时只在已是补零完整形状（HH:MM）且合法的那一刻回传；松散写法（`9:5`）留到
    // 失焦或回车归一化 —— `9:0` 已经是合法时间，逐键回传会把在打的「9:05」冲成「09:005」。
    const trimmed = raw.trim();
    const typed = /^\d{2}:\d{2}$/u.test(trimmed)
      ? normalizeTimeInput(trimmed)
      : undefined;
    if (typed !== undefined) {
      setTypingError(undefined);
      if (typed !== value) onChange(typed);
    } else if (!raw) {
      setTypingError(undefined);
      if (value) onChange('');
    }
  };
  const commit = useCallback(
    (raw: string): void => {
      if (!raw.trim()) {
        setTypingError(undefined);
        if (value) onChange('');
        return;
      }
      const next = normalizeTimeInput(raw);
      if (!next) {
        setTypingError(t('timePicker.invalid'));
        return;
      }
      setTypingError(undefined);
      setText(next);
      if (next !== value) onChange(next);
    },
    [onChange, t, value],
  );

  const choosePart = (hour: number, minute: number): void => {
    const next = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    setText(next);
    setTypingError(undefined);
    onChange(next);
  };

  const control = (
    <InputGroup className={cn(className)}>
      <InputGroupInput
        id={fieldId}
        type='text'
        inputMode='numeric'
        autoComplete='off'
        maxLength={5}
        data-testid={testId}
        className={inputClassName}
        value={text}
        onChange={(event) => handleChange(event.currentTarget.value)}
        onBlur={() => commit(text)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit(event.currentTarget.value);
          }
        }}
        placeholder={t('timePicker.placeholder')}
        required={required}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-invalid={shownError !== undefined || invalid ? true : undefined}
        aria-describedby={shownError !== undefined ? errorId : undefined}
      />
      <InputGroupAddon align='inline-end'>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            render={
              <InputGroupButton
                type='button'
                size='icon-xs'
                variant='ghost'
                disabled={disabled}
                aria-label={t('timePicker.openPicker')}
              />
            }
          >
            <ClockIcon />
          </PopoverTrigger>
          <PopoverContent
            align={narrow ? 'end' : 'start'}
            className='w-auto p-0'
          >
            <div className='flex gap-2 p-2'>
              <TimeColumn
                label={t('timePicker.hours')}
                values={HOURS}
                selected={selectedHour}
                onSelect={(hour) => choosePart(hour, selectedMinute ?? 0)}
              />
              <TimeColumn
                label={t('timePicker.minutes')}
                values={MINUTES}
                selected={selectedMinute}
                onSelect={(minute) => choosePart(selectedHour ?? 0, minute)}
              />
            </div>
            <div className='flex items-center justify-between gap-2 border-t border-border p-2'>
              <Button
                type='button'
                variant='ghost'
                size='sm'
                onClick={() => {
                  const now = new Date();
                  choosePart(now.getHours(), now.getMinutes());
                }}
              >
                {t('timePicker.now')}
              </Button>
              <Button
                type='button'
                variant='ghost'
                size='sm'
                onClick={() => {
                  setText('');
                  setTypingError(undefined);
                  onChange('');
                  setOpen(false);
                }}
              >
                {t('timePicker.clear')}
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      </InputGroupAddon>
    </InputGroup>
  );

  if (label === undefined && shownError === undefined) return control;
  return (
    <Field className={className} data-invalid={shownError ? true : undefined}>
      {label !== undefined ? (
        <FieldLabel htmlFor={fieldId}>
          {label}
          {required ? (
            <span aria-hidden='true' className='text-destructive'>
              *
            </span>
          ) : null}
        </FieldLabel>
      ) : null}
      {control}
      {shownError !== undefined ? (
        <FieldError id={errorId} role='alert'>
          {shownError}
        </FieldError>
      ) : null}
    </Field>
  );
}
