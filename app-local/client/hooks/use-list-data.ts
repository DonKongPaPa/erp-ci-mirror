import { ApiClientError, useApiClient } from '@nocobase/app-client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  useDataChange,
  type DataChange,
  type DataScope,
} from './use-data-changes.js';

export interface ListDataOptions<T> {
  /**
   * Extra attempts after a failed read. Defaults to 0 so existing views keep
   * their request counts; 401/403/404 are never retried.
   */
  retry?: number;
  keepPreviousData?: boolean;
  /** A covered view keeps its data, defers reads and reads again on return. */
  active?: boolean;
  /**
   * What this view reads. An announced change overlapping one of them updates
   * it: a view declaring exactly one scope takes that scope's confirmed result
   * without a request; every other affected view reads again, now when
   * active, otherwise on return.
   */
  scopes?: readonly DataScope[];
  /**
   * Applies a change's confirmed results to the shown data before the
   * verification read, such as adding a created row or dropping a deleted one.
   * Return `undefined` to keep the data until that read.
   */
  merge?: (current: T, change: DataChange) => T | undefined;
}

/** What a view reading a record shows once a confirmed write removed it. */
function removedError(path: string): ApiClientError {
  return new ApiClientError('The record no longer exists.', {
    status: 404,
    reason: 'RECORD_REMOVED',
    method: 'GET',
    url: path,
  });
}

interface InFlightRead {
  readonly promise: Promise<unknown>;
  readonly controller: AbortController;
  /** Views waiting on this read; the network request stops when none are left. */
  subscribers: number;
}

/** One read per path at a time. Entries leave the map as soon as they settle. */
const inflight = new Map<string, InFlightRead>();

function retriable(error: unknown, retry: number, attempt: number): boolean {
  if (attempt > retry) return false;
  if (error instanceof ApiClientError && [401, 403, 404].includes(error.status))
    return false;
  return true;
}

function readInFlight<T>(
  api: ReturnType<typeof useApiClient>,
  path: string,
  retry: number,
): InFlightRead {
  const existing = inflight.get(path);
  if (existing) {
    existing.subscribers += 1;
    return existing;
  }
  const controller = new AbortController();
  let attempt = 0;
  const load = (): Promise<T> => {
    attempt += 1;
    return api.request<T>({ path, signal: controller.signal }).catch(
      (error: unknown) => {
        if (
          controller.signal.aborted ||
          !retriable(error, retry, attempt)
        )
          throw error;
        return load();
      },
    );
  };
  const entry: InFlightRead = {
    promise: load(),
    controller,
    subscribers: 1,
  };
  inflight.set(path, entry);
  const forget = () => {
    if (inflight.get(path) === entry) inflight.delete(path);
  };
  void entry.promise.then(forget, forget);
  return entry;
}

/** A successful result belongs to one query and refresh generation only. */
export function useListData<T>(
  path: string,
  options: boolean | ListDataOptions<T> = false,
) {
  const {
    keepPreviousData = false,
    active = true,
    retry = 0,
    scopes,
    merge,
  } = typeof options === 'boolean' ? { keepPreviousData: options } : options;
  const api = useApiClient();
  const [revision, setRevision] = useState(0);
  const key = useMemo(
    () => ({ path, revision, active }),
    [path, revision, active],
  );
  const generationRef = useRef(0);
  const controllerRef = useRef<AbortController | undefined>(undefined);
  const [result, setResult] = useState<{
    path: string;
    key?: typeof key;
    data?: T;
    error?: unknown;
  }>({ path });
  useEffect(() => {
    if (!active) return;
    const request = new AbortController();
    controllerRef.current = request;
    const ticket = generationRef.current;
    const shared = readInFlight(api, path, retry);
    void (shared.promise as Promise<T>).then(
      (data) => {
        if (!request.signal.aborted && ticket === generationRef.current)
          setResult({ path, key, data });
      },
      (error: unknown) => {
        if (request.signal.aborted || ticket !== generationRef.current) return;
        setResult((old) => ({
          ...(old.path === path &&
          !(
            error instanceof ApiClientError &&
            [401, 403, 404].includes(error.status)
          )
            ? old
            : {}),
          path,
          key,
          error,
        }));
      },
    );
    return () => {
      request.abort();
      shared.subscribers -= 1;
      if (shared.subscribers === 0) {
        shared.controller.abort();
        if (inflight.get(path) === shared) inflight.delete(path);
      }
    };
  }, [api, path, key, active, retry]);
  const invalidate = useCallback(() => {
    // Invalidate synchronously, before React commits the next request effect.
    generationRef.current += 1;
    controllerRef.current?.abort();
    // A generation change must never reuse the read that was just discarded.
    // Other views still waiting on it keep their own subscription; the next
    // effect after reload() starts a fresh shared read for this path.
    inflight.delete(path);
  }, [path]);
  const reload = useCallback(() => {
    invalidate();
    setRevision((value) => value + 1);
  }, [invalidate]);
  const replaceData = useCallback(
    (data: T) => {
      invalidate();
      setResult({ path, key, data });
    },
    [path, key, invalidate],
  );
  useDataChange(scopes, (change) => {
    const exact =
      scopes?.length === 1 ? change.results?.[scopes[0]] : undefined;
    if (exact !== undefined) {
      // The confirmed server outcome is newer than any read in flight.
      if (exact !== null) replaceData(exact as T);
      else {
        // The record is gone: drop its data now rather than waiting for a
        // read, so neither a slow read nor a failed one can show it again.
        invalidate();
        setResult({ path, key, error: removedError(path) });
      }
      return;
    }
    if (merge) {
      invalidate();
      // Merge into the latest state so changes announced together accumulate.
      setResult((old) => {
        const current = old.path === path && !old.error ? old.data : undefined;
        const merged =
          current === undefined ? undefined : merge(current, change);
        return merged === undefined ? old : { ...old, data: merged };
      });
    }
    reload();
  });
  return {
    path: result.path,
    data: result.path === path || keepPreviousData ? result.data : undefined,
    loading: !active || result.path !== path || result.key !== key,
    error: result.path === path ? result.error : undefined,
    revision,
    reload,
    replaceData,
  };
}
