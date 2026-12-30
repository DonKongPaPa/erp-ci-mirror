import {
  useEffect,
  useId,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from 'react';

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

import { useTranslation } from '@nocobase/i18n/client';

import { fieldErrorId } from './field-error-id.js';
import {
  PersonSelect,
  type SelectedPerson,
} from './person-select.js';
import { personSelectLabels } from './select-labels.js';

/**
 * Error text that is actually associated with its control.
 *
 * The field wrappers used on document pages render the control themselves, so
 * they cannot hand `aria-describedby` to it the way `FormField` does. The
 * controls already carry the same `id` as the wrapper; linking through the DOM
 * keeps that contract without changing every call site or the shared UI inputs.
 * Any description the caller already set is preserved on cleanup.
 */
export function LinkedFieldError({
  controlId,
  children,
}: {
  readonly controlId?: string;
  readonly children: ReactNode;
}): ReactElement {
  const generatedId = useId();
  const errorId = controlId ? fieldErrorId(controlId) : `${generatedId}-error`;

  useEffect(() => {
    if (!controlId) return;
    const control = document.getElementById(controlId);
    if (!control) return;
    const previous = control.getAttribute('aria-describedby');
    const previousInvalid = control.getAttribute('aria-invalid');
    const ids = (previous?.split(/\s+/u) ?? []).filter(Boolean);
    if (!ids.includes(errorId)) {
      control.setAttribute('aria-describedby', [...ids, errorId].join(' '));
    }
    // 出错字段同时标成无效：读屏与视觉都靠这一个状态，不再要求每个调用点逐个传 invalid。
    if (previousInvalid !== 'true') control.setAttribute('aria-invalid', 'true');
    return () => {
      const current = control.getAttribute('aria-describedby');
      const remaining = (current?.split(/\s+/u) ?? []).filter(
        (value) => value && value !== errorId,
      );
      if (remaining.length)
        control.setAttribute('aria-describedby', remaining.join(' '));
      else control.removeAttribute('aria-describedby');
      if (
        previousInvalid !== 'true' &&
        control.getAttribute('aria-invalid') === 'true'
      ) {
        if (previousInvalid === null) control.removeAttribute('aria-invalid');
        else control.setAttribute('aria-invalid', previousInvalid);
      }
    };
  }, [controlId, errorId]);

  return <FieldError id={errorId}>{children}</FieldError>;
}

/** Table-cell variant: the control is passed in rather than rendered here. */
export function LinkedCellError({
  control,
  controlId,
  error,
}: {
  readonly control: ReactNode;
  readonly controlId?: string;
  readonly error?: string;
}): ReactElement | null {
  if (!error) return null;
  const id = controlId ?? (isValidElement(control)
    ? (control.props as { id?: string }).id
    : undefined);
  return <LinkedFieldError controlId={id}>{error}</LinkedFieldError>;
}

/** 空值占位：不把服务端没有的码当成 0 或空串显示。 */
export function Dash(): ReactElement {
  return <span className='text-muted-foreground'>—</span>;
}

/**
 * 单据页面自己的字段外壳：标签在上，必填的加星号，错了在下面标出来。
 * 子控件可以传节点，也可以像 `FormField` 那样传渲染函数拿
 * `(id, invalid, describedBy)`；节点形式靠控件自身的 id 完成关联。
 */
export function PageField({
  id,
  label,
  required,
  error,
  hint,
  hideLabel,
  className,
  children,
}: {
  readonly id: string;
  readonly label: ReactNode;
  readonly required?: boolean;
  readonly error?: string;
  readonly hint?: ReactNode;
  readonly hideLabel?: boolean;
  readonly className?: string;
  readonly children:
    | ReactNode
    | ((
        id: string,
        invalid: boolean,
        describedBy: string | undefined,
      ) => ReactNode);
}): ReactElement {
  const invalid = Boolean(error);
  const describedBy = error ? fieldErrorId(id) : undefined;
  return (
    <Field className={className} data-invalid={invalid || undefined}>
      <FieldLabel htmlFor={id} className={hideLabel ? 'sr-only' : undefined}>
        {label}
        {required ? (
          <span aria-hidden='true' className='text-destructive'>
            *
          </span>
        ) : null}
      </FieldLabel>
      {typeof children === 'function'
        ? children(id, invalid, describedBy)
        : children}
      {error ? <LinkedFieldError controlId={id}>{error}</LinkedFieldError> : null}
      {hint ? <FieldDescription>{hint}</FieldDescription> : null}
    </Field>
  );
}

/** 表格里的一格控件：错了标在控件下面。 */
export function CellField({
  invalid,
  error,
  controlId,
  children,
}: {
  readonly invalid: boolean;
  readonly error?: string;
  /** 控件自身没有 id 时（例如组合控件）由调用方指名要关联的控件 id。 */
  readonly controlId?: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <Field
      className='min-w-0'
      data-invalid={invalid || error ? true : undefined}
    >
      {children}
      <LinkedCellError control={children} controlId={controlId} error={error} />
    </Field>
  );
}

interface PageFieldChoice {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
}

/** 下拉字段：标签与控件绑同一个 id，错误照常标在下面。 */
export function SelectField({
  id,
  label,
  hideLabel = false,
  required,
  error,
  hint,
  value,
  onChange,
  options,
  placeholder,
  disabled,
  className = 'min-w-0',
}: {
  readonly id: string;
  readonly label: ReactNode;
  readonly hideLabel?: boolean;
  readonly required?: boolean;
  readonly error?: string;
  readonly hint?: ReactNode;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly options: readonly PageFieldChoice[];
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly className?: string;
}): ReactElement {
  const items = options.map(({ value: key, label: text }) => ({
    value: key,
    label: text,
  }));
  return (
    <PageField
      id={id}
      label={label}
      hideLabel={hideLabel}
      required={required}
      error={error}
      hint={hint}
      className={className}
    >
      <Select
        items={items}
        value={value || null}
        onValueChange={(next) => onChange(next === null ? '' : String(next))}
        disabled={disabled}
      >
        <SelectTrigger
          id={id}
          className='w-full'
          aria-label={typeof label === 'string' ? label : undefined}
          aria-invalid={error ? true : undefined}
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

/**
 * 表单里的人员搜索字段（R028-02）：与 `SelectField` 同版式，控件本身先输入再搜索。
 * 已选的人由调用方从单据行里带进来（`selected`），不为此发不带 q 的请求。
 */
export function PersonSelectField({
  id,
  label,
  error,
  hint,
  value,
  onChange,
  selected,
  disabled,
  required,
  enabled = true,
  className = 'min-w-0',
}: {
  readonly id: string;
  readonly label: string;
  readonly error?: string;
  readonly hint?: ReactNode;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly selected?: SelectedPerson | null;
  readonly disabled?: boolean;
  readonly required?: boolean;
  readonly enabled?: boolean;
  readonly className?: string;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <PageField
      id={id}
      label={label}
      required={required}
      error={error}
      hint={hint}
      className={className}
    >
      <PersonSelect
        id={id}
        value={value}
        onChange={onChange}
        selected={selected}
        disabled={disabled}
        required={required}
        enabled={enabled}
        labels={personSelectLabels(t, label)}
      />
    </PageField>
  );
}
