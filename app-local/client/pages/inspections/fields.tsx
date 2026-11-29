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

import type {
  InspectionScene,
  InspectionStatus,
  InspectionVerdict,
} from './client.js';
import type { Choice } from '../orders/reference.js';

/** 空值占位：不把服务端没算出来的列当 0。 */
export function Dash(): ReactElement {
  return <span className='text-muted-foreground'>—</span>;
}

const TONES: Readonly<
  Record<InspectionStatus, 'neutral' | 'info' | 'success' | 'warning'>
> = {
  pending: 'info',
  passed: 'success',
  partial: 'warning',
  failed: 'warning',
  void: 'neutral',
};

/** 状态徽标：颜色只是辅助，文字写明状态。 */
export function InspectionStatusBadge({
  status,
}: {
  readonly status: InspectionStatus;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <StatusBadge size='sm' tone={TONES[status] ?? 'neutral'}>
      {t(`inspections.status.${status}`)}
    </StatusBadge>
  );
}

/** 场景徽标：一张检验表分 IQC / IPQC / FQC，颜色只作辅助，文字写明场景。 */
export function InspectionSceneBadge({
  scene,
}: {
  readonly scene: InspectionScene;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <StatusBadge size='sm' tone='info'>
      {t(`inspections.scene.${scene}`)}
    </StatusBadge>
  );
}

/** 判定只有通过与不通过；未判定画占位，不当成通过。 */
export function InspectionVerdictText({
  verdict,
}: {
  readonly verdict: InspectionVerdict | null | undefined;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <span className={verdict === 'fail' ? 'text-destructive' : undefined}>
      {verdict === undefined || verdict === null ? (
        <Dash />
      ) : (
        t(`inspections.verdict.${verdict}`)
      )}
    </span>
  );
}

/** 可填字段：标签在上，必填有星号，错误与提示在控件下面。 */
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

/** 下拉字段：标签与控件绑同一个 id。 */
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
        value={value || undefined}
        onValueChange={(value) => onChange(value ?? '')}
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
    </PageField>
  );
}

/** 表格里的一格输入：错了标在下面。 */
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
    <Field className='min-w-0' data-invalid={invalid || error ? true : undefined}>
      {children}
      {error ? <FieldError>{error}</FieldError> : null}
    </Field>
  );
}
