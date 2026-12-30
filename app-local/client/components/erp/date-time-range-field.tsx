'use client';

import { useTranslation } from '@nocobase/i18n/client';
import { format } from 'date-fns';
import { CalendarClockIcon } from 'lucide-react';
import { useState, type ReactElement } from 'react';

import { Calendar } from '#components/ui/calendar';
import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '#components/ui/popover';
import { dateTimeSecondsText } from '#lib/format';
import { cn } from 'cn';

import {
  DATETIME_RANGE_PRESETS,
  isoFromDateTimeParts,
  pad2,
  parseDateTimeBound,
  presetRange,
  type DateTimeBoundParts,
  type DateTimeRangeValue,
} from './date-time-range.js';

function TimePartInput({
  label,
  ariaLabel,
  value,
  max,
  disabled,
  onCommit,
}: {
  readonly label: string;
  readonly ariaLabel: string;
  readonly value: string;
  readonly max: number;
  readonly disabled: boolean;
  readonly onCommit: (next: string) => void;
}): ReactElement {
  const [state, setState] = useState({
    prop: value,
    text: value,
    committed: value,
  });
  if (state.prop !== value) {
    setState({
      prop: value,
      text: value === state.committed ? state.text : value,
      committed: state.committed,
    });
  }
  const commit = (raw: string): void => {
    const digits = raw.replace(/\D/gu, '').slice(0, 2);
    if (digits === '') {
      setState({ ...state, text: digits });
      return;
    }
    const numeric = Number(digits);
    if (numeric <= max) {
      const padded = pad2(numeric);
      setState({ ...state, text: digits, committed: padded });
      onCommit(padded);
    } else {
      setState({ ...state, text: digits });
    }
  };
  const normalize = (): void => {
    const numeric = Number(state.text.replace(/\D/gu, ''));
    if (state.text.trim() !== '' && Number.isInteger(numeric) && numeric <= max) {
      const padded = pad2(numeric);
      setState({ ...state, text: padded });
      if (padded !== value) {
        setState({ ...state, text: padded, committed: padded });
        onCommit(padded);
      }
    } else {
      setState({ ...state, text: value });
    }
  };
  return (
    <label className='flex min-w-0 items-center gap-1 text-xs text-muted-foreground'>
      <span>{label}</span>
      <Input
        type='text'
        inputMode='numeric'
        maxLength={2}
        aria-label={ariaLabel}
        value={state.text}
        disabled={disabled}
        className='h-8 w-10 min-w-0 px-1 text-center tabular-nums'
        onChange={(event) => commit(event.currentTarget.value)}
        onBlur={normalize}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            normalize();
          }
        }}
      />
    </label>
  );
}

function BoundRow({
  label,
  dateLabel,
  value,
  active,
  onActivate,
  parts,
  disabled,
  hourLabel,
  minuteLabel,
  secondLabel,
  onTimeChange,
}: {
  readonly label: string;
  readonly dateLabel: string;
  readonly value: string | undefined;
  readonly active: boolean;
  readonly onActivate: () => void;
  readonly parts: DateTimeBoundParts | undefined;
  readonly disabled: boolean;
  readonly hourLabel: string;
  readonly minuteLabel: string;
  readonly secondLabel: string;
  readonly onTimeChange: (
    part: 'hour' | 'minute' | 'second',
    next: string,
  ) => void;
}): ReactElement {
  return (
    <div className='flex flex-col gap-1'>
      <Button
        type='button'
        variant='outline'
        aria-pressed={active}
        aria-label={`${label} ${dateLabel}`}
        disabled={disabled}
        onClick={onActivate}
        className={cn(
          'h-auto min-w-0 w-full justify-between gap-2 px-2 py-1 text-left text-sm font-normal whitespace-normal',
          active && 'border-primary',
        )}
      >
        <span className='shrink-0 text-xs text-muted-foreground'>{label}</span>
        <span className='min-w-0 truncate tabular-nums'>{value ?? '—'}</span>
      </Button>
      <div className='flex items-center gap-2'>
        <TimePartInput
          label={hourLabel}
          ariaLabel={`${label} ${hourLabel}`}
          value={parts?.hour ?? ''}
          max={23}
          disabled={disabled || parts === undefined}
          onCommit={(next) => onTimeChange('hour', next)}
        />
        <TimePartInput
          label={minuteLabel}
          ariaLabel={`${label} ${minuteLabel}`}
          value={parts?.minute ?? ''}
          max={59}
          disabled={disabled || parts === undefined}
          onCommit={(next) => onTimeChange('minute', next)}
        />
        <TimePartInput
          label={secondLabel}
          ariaLabel={`${label} ${secondLabel}`}
          value={parts?.second ?? ''}
          max={59}
          disabled={disabled || parts === undefined}
          onCommit={(next) => onTimeChange('second', next)}
        />
      </div>
    </div>
  );
}

/**
 * 精确到秒的日期时间区间选择件：日历弹层选日期（项目现有 Calendar）+ 时、分、秒三个输入，
 * 带快捷段与清除。值统一输出 Asia/Shanghai 的 `YYYY-MM-DDTHH:mm:ss+08:00`，空串表示不限。
 */
export interface DateTimeRangeFieldProps {
  readonly from: string;
  readonly to: string;
  readonly onChange: (next: DateTimeRangeValue) => void;
  readonly disabled?: boolean;
}

/** 工具栏里的时间范围：触发按钮 + 日历弹层（日期、时分秒、快捷段、清除）。 */
export function DateTimeRangeField({
  from,
  to,
  onChange,
  disabled = false,
}: DateTimeRangeFieldProps): ReactElement {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<'from' | 'to'>('from');
  const fromParts = parseDateTimeBound(from);
  const toParts = parseDateTimeBound(to);
  const activeParts = active === 'from' ? fromParts : toParts;
  const selectedDate =
    activeParts === undefined
      ? undefined
      : new Date(
          Number(activeParts.date.slice(0, 4)),
          Number(activeParts.date.slice(5, 7)) - 1,
          Number(activeParts.date.slice(8, 10)),
        );
  const label = t('erp.dateTimeRange.label');
  const display =
    from !== '' || to !== ''
      ? `${from !== '' ? dateTimeSecondsText(from) : '—'} ~ ${to !== '' ? dateTimeSecondsText(to) : '—'}`
      : t('erp.dateTimeRange.placeholder');

  const chooseDay = (day: Date | undefined): void => {
    if (day === undefined) return;
    const date = format(day, 'yyyy-MM-dd');
    const current = active === 'from' ? fromParts : toParts;
    const time =
      current ??
      (active === 'from'
        ? { hour: '00', minute: '00', second: '00' }
        : { hour: '23', minute: '59', second: '59' });
    const iso = isoFromDateTimeParts(date, time.hour, time.minute, time.second);
    if (active === 'from') onChange({ from: iso, to });
    else onChange({ from, to: iso });
  };

  const changeTime = (
    part: 'hour' | 'minute' | 'second',
    next: string,
  ): void => {
    const current = active === 'from' ? fromParts : toParts;
    if (current === undefined) return;
    const updated = { ...current, [part]: next };
    const iso = isoFromDateTimeParts(
      updated.date,
      updated.hour,
      updated.minute,
      updated.second,
    );
    if (active === 'from') onChange({ from: iso, to });
    else onChange({ from, to: iso });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type='button'
            variant='outline'
            disabled={disabled}
            aria-label={label}
            data-testid='date-time-range-trigger'
            className='w-full min-w-0 justify-between font-normal'
          />
        }
      >
        <span className='flex min-w-0 items-center gap-1'>
          <CalendarClockIcon aria-hidden='true' className='size-4 shrink-0' />
          <span className='min-w-0 truncate'>{display}</span>
        </span>
      </PopoverTrigger>
      <PopoverContent
        align='start'
        data-testid='date-time-range-popover'
        className='w-80 max-w-(--available-width) overflow-y-auto p-3'
      >
        <div className='flex flex-wrap gap-1'>
          {DATETIME_RANGE_PRESETS.map((preset) => (
            <Button
              key={preset}
              type='button'
              variant='outline'
              size='sm'
              className='h-7 px-2 text-xs'
              onClick={() => {
                onChange(presetRange(preset));
                setOpen(false);
              }}
            >
              {t(`erp.dateTimeRange.presets.${preset}`)}
            </Button>
          ))}
        </div>
        <div className='flex flex-col gap-2'>
          <BoundRow
            label={t('erp.dateTimeRange.from')}
            dateLabel={t('erp.dateTimeRange.date')}
            value={fromParts?.date}
            active={active === 'from'}
            onActivate={() => setActive('from')}
            parts={fromParts}
            disabled={disabled}
            hourLabel={t('erp.dateTimeRange.hour')}
            minuteLabel={t('erp.dateTimeRange.minute')}
            secondLabel={t('erp.dateTimeRange.second')}
            onTimeChange={changeTime}
          />
          <BoundRow
            label={t('erp.dateTimeRange.to')}
            dateLabel={t('erp.dateTimeRange.date')}
            value={toParts?.date}
            active={active === 'to'}
            onActivate={() => setActive('to')}
            parts={toParts}
            disabled={disabled}
            hourLabel={t('erp.dateTimeRange.hour')}
            minuteLabel={t('erp.dateTimeRange.minute')}
            secondLabel={t('erp.dateTimeRange.second')}
            onTimeChange={changeTime}
          />
        </div>
        <Calendar
          mode='single'
          selected={selectedDate}
          defaultMonth={selectedDate}
          onSelect={chooseDay}
        />
        <div className='flex items-center justify-between gap-2 border-t border-border pt-2'>
          <Button
            type='button'
            variant='ghost'
            size='sm'
            onClick={() => {
              onChange({ from: '', to: '' });
              setOpen(false);
            }}
          >
            {t('erp.dateTimeRange.clear')}
          </Button>
          <Button type='button' size='sm' onClick={() => setOpen(false)}>
            {t('erp.dateTimeRange.done')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
