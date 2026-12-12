/**
 * 一页挂十几个动作时，逐个 useCan 会让每个检查各占一组 hook 状态、各等一次授权快照。
 * 这里用一组 key 命名所有检查，一次 Promise.all 取完整批，只留一个结果状态；
 * can/isPending 的口径与框架的 useCan 一致（未回来时 can=false、isPending=true，失败按 false）。
 */
import {
  useAuthorizationClient,
  useAuthorizationRevision,
  type AuthorizationCheck,
} from '@nocobase/app-plugin-authorization/client';
import { useEffect, useMemo, useState } from 'react';

export interface CanAllCheck extends AuthorizationCheck {
  /** 结果里的键，同一批里必须唯一。 */
  readonly key: string;
}

export interface CanAllResult {
  readonly can: boolean;
  readonly isPending: boolean;
}

export function useCanAll(
  checks: readonly CanAllCheck[],
): Readonly<Record<string, CanAllResult>> {
  const client = useAuthorizationClient();
  const revision = useAuthorizationRevision();
  // checks 常写成字面量；用内容签名固定引用，内容不变时不重发整批。
  const signature = checks
    .map(
      ({ key, resource, action }) =>
        `${key}\u0000${resource.type}\u0000${resource.id}\u0000${action}`,
    )
    .join('\u0001');
  // eslint-disable-next-line react-hooks/exhaustive-deps, @eslint-react/exhaustive-deps -- signature 已经覆盖 checks 的全部内容。
  const stableChecks = useMemo(() => checks, [signature]);
  const request = useMemo(
    () => ({ client, revision, checks: stableChecks }),
    [client, revision, stableChecks],
  );
  const [result, setResult] = useState<{
    request: typeof request;
    values: Readonly<Record<string, boolean>>;
  }>();

  useEffect(() => {
    const current = request;
    let active = true;
    void Promise.all(
      current.checks.map(async (check) => {
        try {
          return [check.key, await current.client.can(check)] as const;
        } catch {
          return [check.key, false] as const;
        }
      }),
    ).then((entries) => {
      if (active)
        setResult({ request: current, values: Object.fromEntries(entries) });
    });
    return () => {
      active = false;
    };
  }, [request]);

  const fresh = result?.request === request;
  return Object.fromEntries(
    checks.map((check) => [
      check.key,
      {
        can: fresh ? result.values[check.key] === true : false,
        isPending: !fresh,
      },
    ]),
  );
}
