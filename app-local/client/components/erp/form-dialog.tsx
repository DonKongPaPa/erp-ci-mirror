import { useTranslation } from '@nocobase/i18n/client';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useState,
  type FormEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useNavigate, type To } from 'react-router';

import { ActionGlyph } from '#components/action-glyph';
import { FeedbackForm } from '#components/feedback-form';
import { PendingButton } from '#components/pending-button';
import { RouteDialog } from '#components/route-dialog';
import { useRouteOverlay } from '#components/use-route-overlay';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import { Checkbox } from '#components/ui/checkbox';
import type { ActionIconKey } from '#lib/action-icons';
import { Label } from '#components/ui/label';
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '#components/ui/field';
import { cn } from 'cn';

import { formErrorText, type Translate } from './messages.js';
import { useBlurValidation } from './use-blur-validation.js';
import { usePageLeave } from '../../routing/route-leave-boundary.js';

/**
 * 主数据的新建与编辑对话框（《基座ERP前端设计》2.2）：路由上的子页，标签在输入框上面，
 * 必填的加星号；提交时全量校验，此外字段失焦时只校验它自己和与它相关的跨字段规则，
 * 错了当场标在那一项下面，对话框不关、不清空。输入过程中不报红，离开字段才算数。
 * 页脚「取消」在前，提交按钮在后。做了没保存就想离开会先问一句（`usePageLeave`）。
 */

/** 字段名 → 提示文字。 */
export type FieldErrors = Readonly<Record<string, string | undefined>>;

export interface FormApi<V> {
  readonly values: V;
  readonly set: <K extends keyof V & string>(key: K, value: V[K]) => void;
  /** 失焦查重这类异步校验把结果落到对应字段下面。 */
  readonly setError: (key: string, message: string | undefined) => void;
  readonly errors: FieldErrors;
  readonly busy: boolean;
}

export interface FormDialogProps<V, R> {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  /** 写明是「创建」还是「保存」。 */
  readonly submitLabel: ReactNode;
  /** 提交按钮的图标键；默认 save，新建表单可传 create。 */
  readonly action?: ActionIconKey;
  readonly initialValues: V;
  /** 校验的唯一入口：提交时全量跑，失焦时用当前值按字段重算；有一项就不发请求，光标落到第一项。 */
  readonly validate?: (values: V) => FieldErrors;
  /**
   * 跨字段关系：键字段失焦时，连同值里列出的字段一起重算（例如有效期不早于开始日）。
   * 双向关系在任一边写即可，组件会双向展开；不写时失焦只认当前字段，24 个表单无需逐个改。
   */
  readonly relatedFields?: Readonly<Record<string, readonly string[]>>;
  readonly save: (values: V) => Promise<R>;
  /** 服务端收下了：提示、刷新列表都在这里做，之后对话框自己关。 */
  readonly onSuccess: (result: R) => unknown;
  /**
   * RS-ITM-012 / R-071 条目 7「连续新建」：返回 true 时保存后不关对话框、不导航，
   * 用 resetOnKeep 给出的干净表单继续填。默认不传，既有表单行为不变。
   */
  readonly keepOpen?: (result: R) => boolean;
  readonly resetOnKeep?: (values: V, result: R) => V;
  /**
   * 保存成功、对话框关掉之后去的地址（新记录的详情页，用回包里的 id 拼）。
   * 不能在 onSuccess 里 navigate：关闭对话框的导航（回父路由、replace）在它之后发起，
   * 同一拍里会把它盖回列表；这里等 close 完成后再导航，先后顺序是确定的。
   */
  readonly successTo?: (result: R) => To;
  /** 被拒时哪个规则码落到哪一项下面（编码重复就把光标放到编码上）。 */
  readonly fieldErrors?: (
    error: unknown,
    t: Translate,
  ) => FieldErrors | undefined;
  /**
   * 这些字段一旦有提示就禁用提交按钮（失焦查重判为占用时用）。
   * 不传时提交按钮只受 busy 影响，现有表单行为不变。
   */
  readonly blockSubmitOn?: readonly string[];
  /** 控件 1 到 4 个用窄的（`narrow`），字段多或带选择器的用宽的（默认）。 */
  readonly size?: 'narrow' | 'wide';
  readonly children: (form: FormApi<V>) => ReactNode;
}

interface FormContextValue {
  readonly formId: string;
  readonly errors: FieldErrors;
}

const FormContext = createContext<FormContextValue | null>(null);

function useForm(): FormContextValue {
  const value = useContext(FormContext);
  if (!value)
    throw new Error('Form fields must be rendered inside FormDialog.');
  return value;
}

/** 整个对话框就是一个组件：页面的路由模块默认导出它，字段用渲染函数写。 */
export function FormDialog<V, R>({
  title,
  description,
  submitLabel,
  action = 'save',
  initialValues,
  validate,
  relatedFields,
  save,
  onSuccess,
  keepOpen,
  resetOnKeep,
  successTo,
  fieldErrors,
  blockSubmitOn,
  size = 'wide',
  children,
}: FormDialogProps<V, R>): ReactElement {
  const formId = useId();
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  // 异步查重（setError）单独记一份：blockSubmitOn 只认它。
  // 否则失焦/提交写出的「必填」也会把保存按钮挡住，提交全量校验就跑不起来。
  const [asyncErrors, setAsyncErrors] = useState<FieldErrors>({});
  return (
    <FormContext.Provider value={{ formId, errors }}>
      <RouteDialog
        title={title}
        description={description}
        className={size === 'narrow' ? 'sm:max-w-md' : undefined}
        footer={
          <FormDialogFooter
            formId={formId}
            submitLabel={submitLabel}
            action={action}
            busy={busy}
            blocked={Boolean(blockSubmitOn?.some((key) => asyncErrors[key]))}
          />
        }
      >
        <FormDialogBody
          initialValues={initialValues}
          validate={validate}
          relatedFields={relatedFields}
          save={save}
          onSuccess={onSuccess}
          keepOpen={keepOpen}
          resetOnKeep={resetOnKeep}
          successTo={successTo}
          fieldErrors={fieldErrors}
          busy={busy}
          setBusy={setBusy}
          setErrors={setErrors}
          asyncErrors={asyncErrors}
          setAsyncErrors={setAsyncErrors}
          render={children}
        />
      </RouteDialog>
    </FormContext.Provider>
  );
}

function FormDialogBody<V, R>({
  initialValues,
  validate,
  relatedFields,
  save,
  onSuccess,
  keepOpen,
  resetOnKeep,
  successTo,
  fieldErrors,
  busy,
  setBusy,
  setErrors,
  asyncErrors,
  setAsyncErrors,
  render,
}: {
  readonly initialValues: V;
  readonly validate: FormDialogProps<V, R>['validate'];
  readonly relatedFields: FormDialogProps<V, R>['relatedFields'];
  readonly save: FormDialogProps<V, R>['save'];
  readonly onSuccess: FormDialogProps<V, R>['onSuccess'];
  readonly keepOpen: FormDialogProps<V, R>['keepOpen'];
  readonly resetOnKeep: FormDialogProps<V, R>['resetOnKeep'];
  readonly successTo: FormDialogProps<V, R>['successTo'];
  readonly fieldErrors: FormDialogProps<V, R>['fieldErrors'];
  readonly busy: boolean;
  readonly setBusy: (busy: boolean) => void;
  readonly setErrors: (update: (old: FieldErrors) => FieldErrors) => void;
  readonly asyncErrors: FieldErrors;
  readonly setAsyncErrors: (update: (old: FieldErrors) => FieldErrors) => void;
  readonly render: FormDialogProps<V, R>['children'];
}): ReactElement {
  const { t } = useTranslation();
  // useRouteOverlay 要在 RouteDialog 的上下文里调用，所以表单逻辑放在对话框里面的这一层。
  const { close } = useRouteOverlay();
  const navigate = useNavigate();
  const { formId, errors } = useForm();
  const [values, setValues] = useState<V>(initialValues);
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string>();
  // 提交校验没过时把光标落到第一项；带一个时间戳，连着提交两次也会再落一次。
  const [focus, setFocus] = useState<{
    readonly key: string;
    readonly at: number;
  }>();
  const leave = usePageLeave(touched && !saved, busy);
  const set = useCallback(<K extends keyof V & string>(key: K, value: V[K]) => {
    setTouched(true);
    setValues((old) => ({ ...old, [key]: value }));
    // 只改值，不在这里清红字也不在这里报红：输入过程中不弹红字，
    // 真值以失焦（或提交）时按当前 values 重算为准。
  }, []);

  // 失焦即校验与异步查重提示收在共享钩子里；对话框与整页表单同一份逻辑。
  const { onBlur, setFieldError } = useBlurValidation({
    formId,
    values,
    validate,
    relatedFields,
    setErrors,
    asyncErrors,
    setAsyncErrors,
  });

  useEffect(() => {
    if (!focus) return;
    document.getElementById(`${formId}-${focus.key}`)?.focus();
  }, [focus, formId]);

  const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    const found = validate?.(values) ?? {};
    setErrors(() => found);
    const first = Object.entries(found).find(([, message]) => message)?.[0];
    if (first !== undefined) {
      setFocus({ key: first, at: Date.now() });
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const result = await save(values);
      await onSuccess(result);
      if (keepOpen?.(result) === true) {
        // 连续新建：对话框还开着，换一张干净表单；单位 / 类目 / 类型保留。
        setValues(resetOnKeep?.(values, result) ?? values);
        setErrors(() => ({}));
        setAsyncErrors(() => ({}));
        setSaved(false);
        return;
      }
      setSaved(true);
      // 保存成功了，关掉对话框不再问「放弃未保存的更改」。
      leave.allow();
      await close();
      // 关掉对话框的导航（回父路由）先走完，再去 successTo：它在同一拍里 replace 回父路由，
      // 会盖掉同一拍里更早发起的导航，所以去详情页只能排在 close 之后。
      const destination = successTo?.(result);
      if (destination !== undefined) await navigate(destination);
    } catch (next) {
      setError(formErrorText(next, t));
      setErrors(() => fieldErrors?.(next, t) ?? {});
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <FeedbackForm
        id={formId}
        onSubmit={(event) => void onSubmit(event)}
        onBlur={onBlur}
        className='flex flex-col gap-4'
      >
        {error ? (
          <Alert variant='destructive'>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        {render({ values, set, setError: setFieldError, errors, busy })}
      </FeedbackForm>
      {leave.dialog}
    </>
  );
}

function FormDialogFooter({
  formId,
  submitLabel,
  action,
  busy,
  blocked,
}: {
  readonly formId: string;
  readonly submitLabel: ReactNode;
  readonly action: ActionIconKey;
  readonly busy: boolean;
  readonly blocked: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const { close } = useRouteOverlay();
  return (
    <>
      <Button variant='outline' disabled={busy} onClick={() => void close()}>
        <ActionGlyph action='cancel' />
        {t('actions.cancel')}
      </Button>
      <PendingButton
        type='submit'
        form={formId}
        busy={busy}
        disabled={blocked}
        action={action}
      >
        {submitLabel}
      </PendingButton>
    </>
  );
}

/** 两列的字段栅格；要占满一整行的字段加 `sm:col-span-2`。 */
export function FormGrid({
  children,
}: {
  readonly children: ReactNode;
}): ReactElement {
  return (
    <FieldGroup className='gap-x-4 sm:grid sm:grid-cols-2'>
      {children}
    </FieldGroup>
  );
}

/** 一个可填的字段：标签在上面，必填的加星号，错了在下面标出来。控件用渲染函数拿 `id`、是否出错与错误提示的 id。 */
export function FormField({
  name,
  label,
  required,
  hint,
  className,
  children,
}: {
  readonly name: string;
  readonly label: ReactNode;
  readonly required?: boolean;
  readonly hint?: ReactNode;
  readonly className?: string;
  readonly children: (
    id: string,
    invalid: boolean,
    describedBy: string | undefined,
  ) => ReactNode;
}): ReactElement {
  const { formId, errors } = useForm();
  const id = `${formId}-${name}`;
  const errorId = `${id}-error`;
  const message = errors[name];
  return (
    <Field className={className} data-invalid={message ? true : undefined}>
      <FieldLabel htmlFor={id}>
        {label}
        {required ? (
          <span aria-hidden='true' className='text-destructive'>
            *
          </span>
        ) : null}
      </FieldLabel>
      {children(id, Boolean(message), message ? errorId : undefined)}
      {message ? <FieldError id={errorId}>{message}</FieldError> : null}
      {hint ? <FieldDescription>{hint}</FieldDescription> : null}
    </Field>
  );
}

/** 一组控件当一项（两个勾选框的类型）：标签不带 `htmlFor`，控件自己带无障碍名称。 */
export function FormGroupField({
  label,
  required,
  hint,
  error,
  className,
  children,
}: {
  readonly label: ReactNode;
  readonly required?: boolean;
  readonly hint?: ReactNode;
  readonly error?: string;
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <Field className={className} data-invalid={error ? true : undefined}>
      <FieldLabel>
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

/** 只读的字段（编码、类型、起止时间这一类不能改的）：画成填不进去的样子，不是灰掉的输入框。 */
export function ReadonlyField({
  label,
  value,
  className,
}: {
  readonly label: ReactNode;
  readonly value: ReactNode;
  readonly className?: string;
}): ReactElement {
  return (
    <Field className={className}>
      <FieldLabel>{label}</FieldLabel>
      <div className='flex min-h-8 items-center rounded-lg border border-border bg-muted/50 px-2.5 text-sm'>
        <span className='wrap-anywhere'>{value}</span>
      </div>
    </Field>
  );
}

/** 给一组里的勾选框排成一行，高度与输入框一样。 */
export function CheckRow({
  checked,
  label,
  onCheckedChange,
  className,
}: {
  readonly checked: boolean;
  readonly label: string;
  readonly onCheckedChange: (checked: boolean) => void;
  readonly className?: string;
}): ReactElement {
  const id = useId();
  return (
    <Label
      htmlFor={id}
      className={cn('h-8 w-fit items-center gap-2 font-normal', className)}
    >
      <Checkbox
        id={id}
        aria-label={label}
        checked={checked}
        onCheckedChange={(next) => onCheckedChange(next === true)}
      />
      {label}
    </Label>
  );
}
