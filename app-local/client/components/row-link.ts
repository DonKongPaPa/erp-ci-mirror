import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useHref, useNavigate, type To } from 'react-router';

/**
 * R-101：整行 / 整卡可点时，以下控件自己处理点击，不触发行跳转：
 * 链接、按钮、输入框、勾选框、菜单（含 ⋮ 触发器与菜单项）以及标了
 * `data-row-link-ignore` 的单元格或区域。
 */
const IGNORE_SELECTOR = [
  'a',
  'button',
  'input',
  'select',
  'textarea',
  'label',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="menuitem"]',
  '[role="menu"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[data-row-link-ignore]',
].join(',');

interface RowLinkBlockState {
  readonly blocked: boolean;
  readonly report: (token: symbol, blocked: boolean) => void;
}

const RowLinkBlockContext = createContext<RowLinkBlockState | null>(null);

/** Per-row provider: any component in the row can mark the whole row unclickable. */
export function RowLinkBlockProvider({
  children,
}: {
  readonly children: ReactNode;
}): ReactElement {
  const [blockedTokens, setBlockedTokens] = useState<ReadonlySet<symbol>>(
    () => new Set(),
  );
  const report = useCallback((token: symbol, blocked: boolean) => {
    setBlockedTokens((current) => {
      if (current.has(token) === blocked) return current;
      const next = new Set(current);
      if (blocked) next.add(token);
      else next.delete(token);
      return next;
    });
  }, []);
  const value = useMemo(
    () => ({ blocked: blockedTokens.size > 0, report }),
    [blockedTokens, report],
  );
  return createElement(RowLinkBlockContext.Provider, { value }, children);
}

/** A row component declares whether its DataTable row/card must stay unclickable. */
export function useRowLinkBlocked(blocked: boolean): void {
  const report = useContext(RowLinkBlockContext)?.report;
  const [token] = useState(() => Symbol('row-link-blocked'));
  useEffect(() => {
    if (!report) return;
    report(token, blocked);
    return () => report(token, false);
  }, [blocked, report, token]);
}

/** Whether this click came from a control inside the row/card or while text is selected. */
export function isRowLinkIgnored(event: MouseEvent<HTMLElement>): boolean {
  if (event.defaultPrevented) return true;
  const target = event.target;
  const element =
    target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;
  if (element?.closest(IGNORE_SELECTOR)) return true;
  if (typeof window === 'undefined') return false;
  const selection = window.getSelection?.();
  return Boolean(selection && selection.toString().trim() !== '');
}

export interface RowClickTarget {
  readonly clickable: boolean;
  readonly onClick?: (event: MouseEvent<HTMLElement>) => void;
  readonly onAuxClick?: (event: MouseEvent<HTMLElement>) => void;
}

/**
 * Click behaviour shared by table rows, the default phone card and `RecordCardShell`:
 * navigate to `to` on a plain click, open a new tab on Ctrl / ⌘ / middle click,
 * call `fallback` when there is no address (the existing `onRowClick`), and skip
 * clicks on controls, marked areas or selected text.
 */
export function useRowClickTarget(
  to: To | undefined,
  fallback?: () => void,
): RowClickTarget {
  const navigate = useNavigate();
  const href = useHref(to ?? '');
  const blocked = useContext(RowLinkBlockContext)?.blocked === true;
  const hasTo = to !== undefined && to !== null && to !== '';
  const handle = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      if (blocked) return;
      if (event.button !== 0 && event.button !== 1) return;
      if (isRowLinkIgnored(event)) return;
      if (to === undefined || to === null || to === '') {
        if (event.button !== 0) return;
        fallback?.();
        return;
      }
      if (event.button === 1 || event.metaKey || event.ctrlKey) {
        event.preventDefault();
        window.open(href, '_blank', 'noopener,noreferrer');
        return;
      }
      void navigate(to);
    },
    [blocked, fallback, href, navigate, to],
  );
  if (blocked || (!hasTo && fallback === undefined)) return { clickable: false };
  return { clickable: true, onClick: handle, onAuxClick: handle };
}
