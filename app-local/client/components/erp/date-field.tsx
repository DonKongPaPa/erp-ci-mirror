import { useId, type ReactElement, type ReactNode } from 'react';

import { DatePicker } from '#components/date-picker';

/**
 * 全站共用的日期字段：包应用级 DatePicker，值始终是服务端要的 `YYYY-MM-DD` 字符串。
 * 全站日期输入都走这里，日历的适配只改 DatePicker / Calendar，调用方不用动。
 *
 * 传了 `label` 或 `error` 时自带 Field 外壳（标签、必填星号、错误提示）；
 * 只传 `ariaLabel` / `testId` 时只出裸控件，给外层已有 `Field` 或 `label` 的表单用。
 */
export function DateField({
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
  /** 最小日期，`YYYY-MM-DD`。 */
  readonly min?: string;
  /** 最大日期，`YYYY-MM-DD`。 */
  readonly max?: string;
  readonly error?: string;
  /** 外层表单已有错误提示时，只标 aria-invalid，不在这里重复渲染错误文字。 */
  readonly invalid?: boolean;
  readonly ariaLabel?: string;
  readonly className?: string;
  readonly inputClassName?: string;
  readonly testId?: string;
}): ReactElement {
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  return (
    <DatePicker
      id={fieldId}
      label={label}
      value={value}
      onChange={onChange}
      required={required}
      disabled={disabled}
      min={min}
      max={max}
      error={error}
      invalid={invalid}
      ariaLabel={ariaLabel}
      className={className}
      inputClassName={inputClassName}
      testId={testId}
    />
  );
}
