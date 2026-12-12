import { useApiClient } from '@nocobase/app-client';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { useDataChange } from '#hooks/use-data-changes';

import { SalesTargetsClient, type SalesTargetPage } from './client.js';
import { SALES_TARGETS_SCOPE } from './page-id.js';

interface TargetsState {
  readonly data?: SalesTargetPage;
  readonly error?: unknown;
  readonly loading: boolean;
  readonly reload: () => void;
}

interface Settled {
  /** 这一份结果对应的读取代次；与当前代数不同就是还在读。 */
  readonly version: number;
  readonly data?: SalesTargetPage;
  readonly error?: unknown;
}

/**
 * 员工目标页取全量：服务端分页上限 100，一页 12 个月 × 若干员工很容易超过，
 * 只读第一页会把季度与全年算少。写入后通过数据变更作用域重读。
 *
 * 加载态由「结果代数 != 当前代数」推出来，不在 effect 里同步 setState；
 * 数据只从异步回调进来。
 */
export function useSalesTargets(active: boolean): TargetsState {
  const api = useApiClient();
  const client = useMemo(() => new SalesTargetsClient(api), [api]);
  const [version, setVersion] = useState(0);
  const [settled, setSettled] = useState<Settled>({ version: -1 });

  useDataChange([SALES_TARGETS_SCOPE], () => setVersion((value) => value + 1));

  useEffect(() => {
    if (!active) return;
    let alive = true;
    void client
      .listAll()
      .then((data) => {
        if (alive) setSettled({ version, data });
      })
      .catch((error: unknown) => {
        if (alive) setSettled({ version, error });
      });
    return () => {
      alive = false;
    };
  }, [active, client, version]);

  const reload = useCallback(() => setVersion((value) => value + 1), []);
  const loading = active && settled.version !== version;
  return {
    data: active ? settled.data : undefined,
    error: loading ? undefined : settled.error,
    loading,
    reload,
  };
}
