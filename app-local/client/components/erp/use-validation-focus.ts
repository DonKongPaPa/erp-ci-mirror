import { useCallback, useEffect, useRef, useState } from 'react';

import type { FieldErrors } from './form-dialog.js';

/**
 * 文档表单的校验定位共用件：提交被拦（本地校验或服务端字段错误）后，
 * 滚到文档顺序里第一个出错的控件并聚焦；焦点与提示的关联由字段外壳
 * （`LinkedFieldError` / `PageField` / `CellField`）负责。
 *
 * 同一个错误连续提交两次也要再滚一次：每次调用带一个递增序号，即使键相同也会触发一次新定位。
 */
export interface ErrorFocusAttempt {
  readonly keys: readonly string[];
  readonly seq: number;
}

export type ErrorControlResolver = (key: string) => string | undefined;

function isFocusable(element: HTMLElement): boolean {
  if (element.matches('input, select, textarea, button, a[href], [tabindex], [contenteditable="true"]')) {
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
      return !element.disabled && element.type !== 'hidden';
    }
    if (element instanceof HTMLButtonElement) return !element.disabled;
    return true;
  }
  return element.tabIndex >= 0;
}

function earliest(elements: readonly HTMLElement[]): HTMLElement | undefined {
  if (elements.length === 0) return undefined;
  return [...elements].sort((left, right) => {
    if (left === right) return 0;
    const position = left.compareDocumentPosition(right);
    if (position & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
    if (position & Node.DOCUMENT_POSITION_PRECEDING) return 1;
    return 0;
  })[0];
}

export interface ValidationFocusApi {
  /** 把当前提交的全部错误交给定位钩子：按文档顺序挑第一个能聚焦的控件。 */
  readonly focusErrors: (errors: FieldErrors) => void;
  /** 只定位一个错误键（例如表单里的缺项提示点哪一项就去哪一项）。 */
  readonly focusKey: (key: string) => void;
}

export function useValidationFocus(
  formId: string,
  resolve?: ErrorControlResolver,
): ValidationFocusApi {
  const resolveRef = useRef(resolve);
  useEffect(() => {
    resolveRef.current = resolve;
  }, [resolve]);
  const seqRef = useRef(0);
  const [attempt, setAttempt] = useState<ErrorFocusAttempt>();

  const focusKey = useCallback((key: string) => {
    seqRef.current += 1;
    setAttempt({ keys: [key], seq: seqRef.current });
  }, []);

  const focusErrors = useCallback((errors: FieldErrors) => {
    const keys = Object.keys(errors).filter((key) => Boolean(errors[key]));
    if (keys.length === 0) return;
    seqRef.current += 1;
    setAttempt({ keys, seq: seqRef.current });
  }, []);

  useEffect(() => {
    if (attempt === undefined) return;
    const controls: HTMLElement[] = [];
    const fallbacks: HTMLElement[] = [];
    for (const key of attempt.keys) {
      const custom = resolveRef.current?.(key);
      const ids = [
        ...(custom === undefined ? [] : [custom]),
        `${formId}-${key}`,
        `${formId}-${key}-error`,
      ];
      let control: HTMLElement | null = null;
      let fallback: HTMLElement | null = null;
      for (const id of ids) {
        const element = document.getElementById(id);
        if (element === null) continue;
        if (isFocusable(element)) {
          control = element;
          break;
        }
        if (fallback === null) fallback = element;
      }
      if (control !== null) controls.push(control);
      else if (fallback !== null) fallbacks.push(fallback);
    }
    const target = earliest(controls) ?? earliest(fallbacks);
    if (target === undefined) return;
    if (!isFocusable(target)) target.setAttribute('tabindex', '-1');
    target.scrollIntoView?.({ block: 'center', inline: 'nearest' });
    target.focus({ preventScroll: true });
  }, [attempt, formId]);

  return { focusErrors, focusKey };
}
