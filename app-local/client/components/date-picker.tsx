'use client';

import { useTranslation } from '@nocobase/i18n/client';
import { format, isAfter, isBefore } from 'date-fns';
import { CalendarDaysIcon } from 'lucide-react';
import {
  useCallback,
  useId,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from 'react';

import {
  normalizeDateInput,
  parseFieldDate,
} from '#components/erp/date';
import { Calendar } from '#components/ui/calendar';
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

const NARROW_VIEWPORT = '(max-width: 767px)';

function narrowMedia(): MediaQueryList | undefined {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function'
    ? window.matchMedia(NARROW_VIEWPORT)
    : undefined;
}

/**
 * 窄屏把日历的右边缘贴住触发按钮：弹层在视口右侧打开时，start 对齐会把整块日历
 * 顶出视口；Base UI 的 shift 再负责把越界部分夹回来。订阅而不是只读一次，旋转
 * 屏幕或拉窄窗口后对齐方式会跟着换，不必重挂载输入框。
 */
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
 * 应用级日期选择器：可打字的文本框 + 日历弹层，两者都产出 `YYYY-MM-DD` 字符串。
 * 值对外的形状与原来的原生日期输入一致，调用方（含共享的 DateField）不用改数据流。
 */
export function DatePicker({
  id,
  label,
  value,
  onChange,
  required = false,
  disabled = false,
  min,
  max,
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
  /** 可选的最早日期，`YYYY-MM-DD`。 */
  readonly min?: string;
  /** 可选的最晚日期，`YYYY-MM-DD`。 */
  readonly max?: string;
  readonly error?: string;
  /** 外层表单已有错误提示时只标 aria-invalid，不在这里重复渲染错误文字。 */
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
  const [month, setMonth] = useState<Date | undefined>(undefined);
  const [syncedValue, setSyncedValue] = useState(value);

  // 地址栏清空筛选、表单重置等外部改动按新值重画；渲染期调整本地态，不留输入残留。
  if (syncedValue !== value) {
    setSyncedValue(value);
    setText(value);
    setTypingError(undefined);
  }

  const minDate = min ? parseFieldDate(min) : undefined;
  const maxDate = max ? parseFieldDate(max) : undefined;
  const inRange = useCallback(
    (day: Date): boolean => {
      const earliest = min ? parseFieldDate(min) : undefined;
      const latest = max ? parseFieldDate(max) : undefined;
      return (
        !(earliest && isBefore(day, earliest)) &&
        !(latest && isAfter(day, latest))
      );
    },
    [min, max],
  );

  const shownError = error ?? typingError;
  // 手打的松散写法（`2026/1/5`）在提交（失焦、回车）时归一化补零；打字途中不回传松散值：
  // `2026-1-5` 的前缀 `2026-1-` 都不算合法日期，逐键回传只在补零完整形状上发生。
  const typedDate = normalizeDateInput(text);
  const selectedDate =
    typedDate === undefined ? undefined : parseFieldDate(typedDate);
  const commitText = useCallback(
    (raw: string): void => {
      const next = raw.trim();
      if (!next) {
        setTypingError(undefined);
        if (value) onChange('');
        return;
      }
      const normalized = normalizeDateInput(next);
      if (normalized === undefined) {
        setTypingError(t('datePicker.invalid'));
        return;
      }
      const day = parseFieldDate(normalized);
      if (!day || !inRange(day)) {
        setTypingError(t('datePicker.invalid'));
        return;
      }
      setTypingError(undefined);
      if (normalized !== value) onChange(normalized);
      setText(normalized);
    },
    [inRange, onChange, t, value],
  );

  const handleChange = (raw: string): void => {
    setText(raw);
    // 打字时只在构成合法日期的那一刻回传；不合法留到失焦才报错，不打断输入。
    const typed = parseFieldDate(raw.trim());
    if (typed && inRange(typed)) {
      setTypingError(undefined);
      if (raw.trim() !== value) onChange(raw.trim());
    } else if (!raw) {
      setTypingError(undefined);
      if (value) onChange('');
    }
  };

  const chooseDay = (day: Date | undefined): void => {
    if (!day || !inRange(day)) return;
    const next = format(day, 'yyyy-MM-dd');
    setText(next);
    setTypingError(undefined);
    onChange(next);
    setOpen(false);
  };

  const disabledDays = [
    ...(minDate ? [{ before: minDate }] : []),
    ...(maxDate ? [{ after: maxDate }] : []),
  ];

  const control = (
    <InputGroup className={cn(className)}>
      <InputGroupInput
        id={fieldId}
        type='text'
        data-testid={testId}
        className={inputClassName}
        value={text}
        onChange={(event) => handleChange(event.currentTarget.value)}
        onBlur={() => commitText(text)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commitText(event.currentTarget.value);
          }
        }}
        placeholder={t('datePicker.placeholder')}
        required={required}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-invalid={shownError !== undefined || invalid ? true : undefined}
        aria-describedby={shownError !== undefined ? errorId : undefined}
      />
      <InputGroupAddon align='inline-end'>
        <Popover
          open={open}
          onOpenChange={(next) => {
            if (next) setMonth(selectedDate ?? new Date());
            setOpen(next);
          }}
        >
          <PopoverTrigger
            render={
              <InputGroupButton
                type='button'
                size='icon-xs'
                variant='ghost'
                disabled={disabled}
                aria-label={t('datePicker.openCalendar')}
              />
            }
          >
            <CalendarDaysIcon />
          </PopoverTrigger>
          <PopoverContent
            align={narrow ? 'end' : 'start'}
            className='w-auto p-0'
          >
            <Calendar
              mode='single'
              selected={selectedDate}
              defaultMonth={month}
              onSelect={chooseDay}
              disabled={disabledDays}
            />
            <div className='flex items-center justify-between gap-2 border-t border-border p-2'>
              <Button
                type='button'
                variant='ghost'
                size='sm'
                onClick={() => chooseDay(new Date())}
              >
                {t('datePicker.today')}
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
                {t('datePicker.clear')}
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
