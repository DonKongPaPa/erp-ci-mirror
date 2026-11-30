import { useCallback, useRef, type FocusEvent } from 'react';

import type { FieldErrors } from './form-dialog.js';

/**
 * 失焦即校验（对话框表单与整页表单共用）：字段离开时按当前值重算它自己和与它相关的字段，
 * 错了当场标在那一项下面；输入过程中不报红。提交时的全量校验仍由调用方自己跑，本钩子不挡路。
 *
 * 控件 id 必须是 `<formId>-<字段名>`，字段名就是校验结果里的键；跨字段关系用 relatedFields 声明，
 * 一边失焦就把整组一起激活。异步查重（失焦查重）写出的提示单独记，失焦重算不覆盖它。
 */

/** 写普通校验提示的 setter，形状与 `useState` 的 setter 一致。 */
export type SetFieldErrors = (
  update: (old: FieldErrors) => FieldErrors,
) => void;

export interface BlurValidationOptions<V> {
  /** 表单 id；字段控件 id 形如 `<formId>-<字段名>`。 */
  readonly formId: string;
  /** 当前表单值，失焦时按它重算。 */
  readonly values: V;
  /** 与提交共用的校验入口。 */
  readonly validate?: (values: V) => FieldErrors;
  /** 跨字段关系：声明的任一边失焦，整组一起重算；不写则只认当前字段与已经离开过的字段。 */
  readonly relatedFields?: Readonly<Record<string, readonly string[]>>;
  readonly setErrors: SetFieldErrors;
  /**
   * 下拉选择控件不走失焦校验：Radix 在 trigger 失焦时值还没提交，选完即定值。
   * 对话框表单不传这一项，行为不变；整页表单传 true，只校验真正输入出来的字段。
   */
  readonly skipComboboxBlur?: boolean;
  /** 异步查重写出的提示；失焦重算不覆盖它们。 */
  readonly asyncErrors?: FieldErrors;
  /** 传了它 `setFieldError` 才会把异步提示另记一份（供禁用提交按钮用）。 */
  readonly setAsyncErrors?: SetFieldErrors;
}

export interface BlurValidationApi {
  readonly onBlur: (event: FocusEvent<HTMLFormElement>) => void;
  readonly setFieldError: (key: string, message: string | undefined) => void;
}

const NO_ERRORS: FieldErrors = {};

export function useBlurValidation<V>({
  formId,
  values,
  validate,
  relatedFields,
  setErrors,
  skipComboboxBlur,
  asyncErrors = NO_ERRORS,
  setAsyncErrors,
}: BlurValidationOptions<V>): BlurValidationApi {
  // 已经离开过的字段：失焦时只重算这些字段，没离开过的字段不提前标红。
  // 用 ref 而不是 state：一次失焦里要立刻用同一份集合参与计算，不必等下一次渲染。
  const activeFieldsRef = useRef<Set<string>>(new Set());

  const onBlur = (event: FocusEvent<HTMLFormElement>): void => {
    const target = event.target as HTMLElement | null;
    const prefix = `${formId}-`;
    if (!target || !target.id.startsWith(prefix)) return;
    const field = target.id.slice(prefix.length);
    if (!field) return;
    if (
      skipComboboxBlur &&
      (target.getAttribute('role') === 'combobox' ||
        target.getAttribute('aria-haspopup') !== null)
    )
      return;

    const active = activeFieldsRef.current;
    active.add(field);
    // 跨字段规则：声明的任一边失焦，就把那组字段一起激活重算。
    for (const [key, others] of Object.entries(relatedFields ?? {})) {
      if (key === field || others?.includes(field)) {
        active.add(key);
        for (const other of others ?? []) active.add(other);
      }
    }
    const found = validate?.(values) ?? {};
    setErrors((old) => {
      const next: Record<string, string | undefined> = { ...old };
      // 只覆盖已激活的字段，其余（提交或服务端先前的落点）保持原样。
      // 异步查重写出的提示不被本地规则覆盖，按钮的禁用态与红字保持一致。
      for (const key of active) {
        if (asyncErrors[key] === undefined) next[key] = found[key];
      }
      return next;
    });
  };

  // 异步校验（失焦查重）只写一个字段；它同时记进 asyncErrors 供 blockSubmitOn 用，
  // 与失焦/提交写出的普通校验错误分开，两者互不挡路。
  const setFieldError = useCallback(
    (key: string, message: string | undefined) => {
      setErrors((old) => ({ ...old, [key]: message }));
      setAsyncErrors?.((old) => ({ ...old, [key]: message }));
    },
    [setErrors, setAsyncErrors],
  );

  return { onBlur, setFieldError };
}
