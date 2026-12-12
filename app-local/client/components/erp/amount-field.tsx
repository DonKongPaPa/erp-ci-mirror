/**
 * 全站共享的金额框（批 0 地基）。默认两位小数、千分位显示，`inputMode='decimal'`
 * 在手机上弹数字键盘。对外回传与现有 `AmountInput` 一致的**数字字符串**给服务端
 * （例如 `1234567.5` / `1234.50`，不带千分位逗号），显示时才加千分位。
 * 金额框带货币符号（默认 `¥`，与 `formatAmount` 的显示口径一致）；符号只是框内的前缀提示，
 * 输入值本身不带符号，也不参与提交。
 * 文案全部由调用方以 props 传入，控件内不调用 `t()`。
 *
 * 用法：
 *   <AmountField id='amount' label='Amount' value={amount} onChange={setAmount}
 *                min={0} placeholder='Amount' rangeError='Out of range' />
 *   <AmountField id='price' label='Unit price' value={price} onChange={setPrice}
 *                min={0} precision={4} />   // decimal(18,4) 的单价列
 * 未聚焦时按 `precision` 补位并加千分位（默认 `1,234.50`）；聚焦时显示可编辑的原值；
 * 失焦按 `precision` 补位。调用方不传 `precision` 时行为与批 0 完全一致。
 * `min >= 0` 时输入里的负号被去掉；超范围显示 `rangeError` 并置 `aria-invalid`。
 */
import { useState } from 'react';

import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from '#components/ui/input-group';

export interface AmountFieldProps {
  readonly id?: string;
  readonly label: string;
  /** 受控的原始数字字符串，不带千分位；空串是空值。 */
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly min?: number;
  /** 允许的小数位数；默认 2（金额列），单价这类 decimal(18,4) 列传 4。 */
  readonly precision?: number;
  /** 框内的货币符号；默认 `¥`。只影响显示，不进输入值。 */
  readonly currency?: string;
  readonly required?: boolean;
  readonly disabled?: boolean;
  readonly error?: string;
  readonly rangeError?: string;
  readonly placeholder?: string;
  readonly className?: string;
}

/** 千分位 + 按 precision 补位；非数字原样退回，不让空值变成 `0.00`。 */
function formatAmount(raw: string, precision: number): string {
  if (raw.trim() === '') return '';
  const number = Number(raw);
  if (!Number.isFinite(number)) return raw;
  const sign = number < 0 ? '-' : '';
  const [whole, fraction] = Math.abs(number).toFixed(precision).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return fraction === undefined ? `${sign}${grouped}` : `${sign}${grouped}.${fraction}`;
}

/** 编辑中的清理：去千分位、按最小值决定负号、最多 precision 位小数。 */
function cleanAmountInput(raw: string, min: number | undefined, precision: number): string {
  const noNegative = min !== undefined && min >= 0;
  let next = raw.replace(/,/g, '').replace(/\s/g, '').replace(noNegative ? /[^0-9.]/g : /[^0-9.-]/g, '');
  const firstDash = next.indexOf('-');
  if (firstDash !== 0) next = next.replace(/-/g, '');
  else next = `-${next.slice(1).replace(/-/g, '')}`;
  const dot = next.indexOf('.');
  if (dot !== -1) {
    const [whole, fraction = ''] = next.split('.');
    next = `${whole}.${fraction.slice(0, precision)}`;
  }
  return next;
}

function belowMin(value: string, min?: number): boolean {
  if (min === undefined || value.trim() === '') return false;
  const number = Number(value);
  return Number.isFinite(number) && number < min;
}

export function AmountField({
  id,
  label,
  value,
  onChange,
  min,
  precision = 2,
  currency = '¥',
  required,
  disabled,
  error,
  rangeError,
  placeholder,
  className,
}: AmountFieldProps) {
  const [editing, setEditing] = useState(false);
  const invalidRange = belowMin(value, min);
  const message = error ?? (invalidRange ? rangeError : undefined);
  const invalid = Boolean(error) || invalidRange;

  const onBlur = (): void => {
    setEditing(false);
    if (value.trim() !== '' && Number.isFinite(Number(value))) {
      const fixed = Number(value).toFixed(precision);
      if (fixed !== value) onChange(fixed);
    }
  };

  return (
    <div className='flex min-w-0 flex-col gap-1'>
      <InputGroup className={className}>
        <InputGroupAddon align='inline-start'>
          <InputGroupText>{currency}</InputGroupText>
        </InputGroupAddon>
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
          value={editing ? value : formatAmount(value, precision)}
          onFocus={() => setEditing(true)}
          onBlur={onBlur}
          onChange={(event) => onChange(cleanAmountInput(event.target.value, min, precision))}
        />
      </InputGroup>
      {message ? (
        <p role='alert' className='text-sm text-destructive'>
          {message}
        </p>
      ) : null}
    </div>
  );
}
