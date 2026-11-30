import { useCallback, useSyncExternalStore } from 'react';

/** 打样页与 AI 面板共用的媒体查询：jsdom 按用例 stub `matchMedia`，浏览器里是真值。 */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const media =
        typeof window !== 'undefined' && typeof window.matchMedia === 'function'
          ? window.matchMedia(query)
          : undefined;
      if (typeof media?.addEventListener !== 'function') return () => {};
      media.addEventListener('change', onChange);
      return () => media.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () =>
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia(query).matches
        : false,
    () => false,
  );
}

export const NARROW_QUERY = '(max-width: 767px)';
export const WIDE_QUERY = '(min-width: 1280px)';
