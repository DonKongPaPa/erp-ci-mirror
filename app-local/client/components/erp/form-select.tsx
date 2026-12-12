import type { ReactElement } from 'react';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';
import { cn } from 'cn';

/** 表单下拉的选项：`value` 为空串表示「未选择」。 */
export interface FormOption {
  readonly value: string;
  readonly label: string;
}

/**
 * 表单里的下拉：标签与报错由外层的 `FormField` 出，这里只管触发器与选项。
 * `id` 接 `FormField` 给的，标签才对得上这一个控件。
 */
export function FormSelect({
  id,
  invalid,
  value,
  options,
  onChange,
  className,
  ariaLabel,
}: {
  readonly id: string;
  readonly invalid: boolean;
  readonly value: string;
  readonly options: readonly FormOption[];
  readonly onChange: (value: string) => void;
  readonly className?: string;
  /** 小表里没有 FormField 标签时，用这个名字给图标与读屏软件。 */
  readonly ariaLabel?: string;
}): ReactElement {
  return (
    <Select
      items={options}
      value={value}
      onValueChange={(next) => onChange(String(next))}
    >
      <SelectTrigger
        id={id}
        aria-invalid={invalid}
        aria-label={ariaLabel}
        className={cn('w-full', className)}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
