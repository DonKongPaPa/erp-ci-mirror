/**
 * 全站共享的数字框（批 0 地基）。后面的批次用它替换各页只有 `inputMode='decimal'` 的
 * `NumberInput`：带单位后缀、最小值/最大值/步长/小数位，负数由最小值决定能不能打，
 * 手机上弹数字键盘。控件不自造文案 —— `label`、`placeholder`、`rangeError`、
 * `error` 全由调用方传（词条留在各页自己的 locale 里），因此这里不调用 `t()`。
 *
 * 用法：
 *   <NumberField id='qty' label='Quantity' value={qty} onChange={setQty}
 *                min={0} max={9999} step={1} precision={2} unit='件'
 *                placeholder='Quantity' rangeError='Out of range' />
 * 对外回传的是清理过的**字符串**（与现有 NumberInput 一致）；空串表示空值。
 * 设了 `min >= 0` 时输入里的负号被直接去掉；`precision` 限制小数位数；
 * `step` 让 ↑/↓ 键按步长增减并夹在 [min, max] 内。超范围时显示 `rangeError` 并置
 * `aria-invalid`，不替调用方改值。
 */
import type { KeyboardEvent } from 'react';

import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from '#components/ui/input-group';

export interface NumberFieldProps {
  readonly id?: string;
  /** 无障碍名称；页面用 `<Label htmlFor={id}>` 时也要传它。 */
  readonly label: string;
  /** 受控值，数字字符串；空串是空值。 */
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  /** 允许的小数位数；0 表示整数。 */
  readonly precision?: number;
  /** 单位后缀，例如 `件` 或 ` kg`（前面的空格由调用方决定）。 */
  readonly unit?: string;
  readonly required?: boolean;
  readonly disabled?: boolean;
  /** 表单提交校验给的提示。 */
  readonly error?: string;
  /** 超范围时的提示，由调用方提供译文。 */
  readonly rangeError?: string;
  readonly placeholder?: string;
  readonly className?: string;
}

/** 只保留合法的数字字符；最小值非负时不留负号。 */
function cleanNumberInput(
  raw: string,
  min?: number,
  precision?: number,
): string {
  const noNegative = min !== undefined && min >= 0;
  let next = raw.replace(/,/g, '').replace(noNegative ? /[^0-9.]/g : /[^0-9.-]/g, '');
  const firstDash = next.indexOf('-');
  if (firstDash !== 0) next = next.replace(/-/g, '');
  else next = `-${next.slice(1).replace(/-/g, '')}`;

  const dot = next.indexOf('.');
  if (dot !== -1) {
    next = `${next.slice(0, dot + 1)}${next.slice(dot + 1).replace(/\./g, '')}`;
    if (precision === 0) next = next.slice(0, dot);
    else if (precision !== undefined) {
      const [whole, fraction = ''] = next.split('.');
      next = `${whole}.${fraction.slice(0, precision)}`;
    }
  }
  return next;
}

function inRange(value: string, min?: number, max?: number): boolean {
  if (value.trim() === '') return true;
  const number = Number(value);
  if (!Number.isFinite(number)) return true;
  return !(
    (min !== undefined && number < min) ||
    (max !== undefined && number > max)
  );
}

function stepValue(current: string, step: number, min?: number, max?: number): string {
  const base = current.trim() === '' ? 0 : Number(current);
  if (!Number.isFinite(base)) return current;
  const next = Math.min(max ?? Number.POSITIVE_INFINITY, Math.max(min ?? Number.NEGATIVE_INFINITY, base + step));
  return String(Number(next.toFixed(10)));
}

export function NumberField({
  id,
  label,
  value,
  onChange,
  min,
  max,
  step,
  precision,
  unit,
  required,
  disabled,
  error,
  rangeError,
  placeholder,
  className,
}: NumberFieldProps) {
  const outOfRange = !inRange(value, min, max);
  const message = error ?? (outOfRange ? rangeError : undefined);
  const invalid = Boolean(error) || outOfRange;

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (step === undefined || disabled) return;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    onChange(stepValue(value, event.key === 'ArrowUp' ? step : -step, min, max));
  };

  return (
    <div className='flex min-w-0 flex-col gap-1'>
      <InputGroup className={className}>
        <InputGroupInput
          id={id}
          aria-label={label}
          aria-required={required || undefined}
          aria-invalid={invalid || undefined}
          type='text'
          inputMode='decimal'
          autoComplete='off'
          disabled={disabled}
          placeholder={placeholder}
          value={value}
          onKeyDown={onKeyDown}
          onChange={(event) => onChange(cleanNumberInput(event.target.value, min, precision))}
        />
        {unit ? (
          <InputGroupAddon align='inline-end'>
            <InputGroupText>{unit}</InputGroupText>
          </InputGroupAddon>
        ) : null}
      </InputGroup>
      {message ? (
        <p role='alert' className='text-sm text-destructive'>
          {message}
        </p>
      ) : null}
    </div>
  );
}
