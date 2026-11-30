import { useTranslation } from '@nocobase/i18n/client';
import { type ReactElement, type ReactNode } from 'react';

import { StatusBadge } from '#components/status-badge';
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '#components/ui/field';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';

import type { Choice } from '../orders/reference.js';
import type { StocktakingStatus } from './client.js';

/** 空值占位：不把服务端没算出来的盈亏当成 0。 */
export function Dash(): ReactElement {
  return <span className='text-muted-foreground'>—</span>;
}

const TONES: Readonly<
  Record<StocktakingStatus, 'neutral' | 'info' | 'success'>
> = {
  staging: 'info',
  finished: 'success',
  void: 'neutral',
};

/** 状态徽标：颜色只是辅助，文字写明状态。 */
export function StocktakingStatusBadge({
  status,
}: {
  readonly status: StocktakingStatus;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <StatusBadge size='sm' tone={TONES[status] ?? 'neutral'}>
      {t(`stocktaking.status.${status}`)}
    </StatusBadge>
  );
}

export function PageField({
  id,
  label,
  required,
  error,
  hint,
  className,
  children,
}: {
  readonly id: string;
  readonly label: ReactNode;
  readonly required?: boolean;
  readonly error?: string;
  readonly hint?: ReactNode;
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <Field className={className} data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>
        {label}
        {required ? (
          <span aria-hidden='true' className='text-destructive'>
            *
          </span>
        ) : null}
      </FieldLabel>
      {children}
      {error ? <FieldError>{error}</FieldError> : null}
      {hint ? <FieldDescription>{hint}</FieldDescription> : null}
    </Field>
  );
}

export function SelectField({
  id,
  label,
  required,
  error,
  value,
  onChange,
  options,
  placeholder,
  disabled,
}: {
  readonly id: string;
  readonly label: ReactNode;
  readonly required?: boolean;
  readonly error?: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly options: readonly Choice[];
  readonly placeholder?: string;
  readonly disabled?: boolean;
}): ReactElement {
  return (
    <PageField id={id} label={label} required={required} error={error}>
      <Select
        items={[...options]}
        // 从第一次渲染起就是受控的空值：选项异步回来或用户选中后才变成字符串，
        // 否则 Base UI 会报「uncontrolled → controlled」（委外单选供应商时可见）。
        value={value || null}
        onValueChange={(value) => onChange(value ?? '')}
        disabled={disabled}
      >
        <SelectTrigger
          id={id}
          aria-label={typeof label === 'string' ? label : undefined}
        >
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem
              key={option.value}
              value={option.value}
              disabled={option.disabled}
            >
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </PageField>
  );
}

export function CellField({
  invalid,
  error,
  children,
}: {
  readonly invalid: boolean;
  readonly error?: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <Field
      className='min-w-0'
      data-invalid={invalid || error ? true : undefined}
    >
      {children}
      {error ? <FieldError>{error}</FieldError> : null}
    </Field>
  );
}
