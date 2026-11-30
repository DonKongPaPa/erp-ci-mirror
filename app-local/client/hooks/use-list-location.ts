import { useCallback, useState } from 'react';
import {
  useLocation,
  useOutlet,
  useResolvedPath,
  useSearchParams,
} from 'react-router';
import { useRouteSearches } from '../routing/route-context.js';

/** Covered lists keep their own query; returning activates a fresh read. */
export function useListLocation() {
  const location = useLocation();
  const listPath = useResolvedPath('.').pathname;
  const child = useOutlet();
  const searches = useRouteSearches();
  const [current, setParams] = useSearchParams();
  const active =
    (listPath === '/' && child === null) ||
    location.pathname.replace(/\/$/u, '') === listPath.replace(/\/$/u, '');
  const params = active
    ? current
    : new URLSearchParams(searches.get(listPath) ?? '');
  // Search is written to the address bar as a replace navigation. A history-level
  // write need not reach the router's location, so keep what the field applied here
  // until the URL catches up (SIMU-F09).
  const urlQ = current.get('q') ?? '';
  const [pending, setPending] = useState<{ value: string; urlQ: string }>();
  // 提交前的 q 取自 router 读侧（不是地址栏）：router 还停在它上面时说明写入尚未追上，
  // 要继续用提交值（连续搜索）；router 变成别的值则是外部导航，必须放手。
  let applied = pending;
  if (applied && (urlQ === applied.value || urlQ !== applied.urlQ)) {
    applied = undefined;
    setPending(undefined);
  }
  // 搜索提交时页码已在地址栏清掉；router 读侧滞后时请求也要按第一页取。
  const viewParams = applied ? new URLSearchParams(params) : params;
  if (applied) viewParams.delete('page');
  const q = applied ? applied.value : urlQ || params.get('q') || '';
  const setSearch = useCallback(
    (value: string) => {
      setPending({ value, urlQ });
      setParams(
        (old) => {
          const next = new URLSearchParams(old);
          next.delete('page');
          if (value) next.set('q', value);
          else next.delete('q');
          return next;
        },
        { replace: true },
      );
    },
    [setParams, urlQ],
  );
  const clearSearch = useCallback(() => setPending(undefined), []);
  return { params: viewParams, setParams, active, q, setSearch, clearSearch };
}
