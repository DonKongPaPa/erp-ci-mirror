import { useCallback, useEffect, useState } from 'react';

/** 详情页读一张单据：授权未落定或 id 为空时不发请求，避免越权读出内容。 */
export function useDoc<T>(
  load: () => Promise<T>,
  id: string,
  enabled: boolean,
): {
  readonly data: T | undefined;
  readonly error: unknown;
  readonly loading: boolean;
  readonly reload: () => void;
} {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<unknown>();
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  const loading = enabled && Boolean(id) && data === undefined && error === undefined;

  useEffect(() => {
    if (!enabled || !id) return;
    const controller = new AbortController();
    let active = true;
    void (async () => {
      try {
        const doc = await load();
        if (active && !controller.signal.aborted) {
          setData(doc);
          setError(undefined);
        }
      } catch (cause) {
        if (active && !controller.signal.aborted) setError(cause);
      }
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [load, id, enabled, version]);

  return { data, error, loading, reload };
}
