import { useTranslation } from '@nocobase/i18n/client';
import { type ReactElement, type ReactNode } from 'react';

import {
  Field,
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
import { StatusBadge } from '#components/status-badge';

import type { Choice } from '../orders/reference.js';
import type { DocStatus } from './client.js';

const TONES: Readonly<Record<DocStatus, 'neutral' | 'info' | 'success'>> = {
  draft: 'info',
  posted: 'success',
  void: 'neutral',
};

/** 状态徽标：颜色只是辅助，文字写明状态（中文草稿 / 已过账 / 已作废）。 */
export function ProductionStatusBadge({
  status,
}: {
  readonly status: DocStatus;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <StatusBadge size='sm' tone={TONES[status] ?? 'neutral'}>
      {t(`productionMaterials.status.${status}`)}
    </StatusBadge>
  );
}

export function Dash(): ReactElement {
  return <span className='text-muted-foreground'>—</span>;
}

/**
 * 本片表单专用的受控下拉：从第一次渲染起就传 `null`（受控的空值），
 * 数据回来或用户选中后变成字符串，始终是受控状态。
 * 不能复用 returns/fields.tsx 的 `SelectField`：它把空串转成 `undefined`，
 * 异步选项回来后变成有值，Base UI 会报「uncontrolled → controlled」。
 */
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
    <Field className='min-w-0' data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>
        {label}
        {required ? (
          <span aria-hidden='true' className='text-destructive'>
            *
          </span>
        ) : null}
      </FieldLabel>
      <Select
        items={[...options]}
        value={value || null}
        onValueChange={(next) => onChange(next ?? '')}
        disabled={disabled}
      >
        <SelectTrigger id={id} aria-label={typeof label === 'string' ? label : undefined}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {error ? <FieldError>{error}</FieldError> : null}
    </Field>
  );
}
