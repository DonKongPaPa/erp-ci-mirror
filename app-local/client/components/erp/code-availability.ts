import { useApiClient, type ApiClient } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useCallback, useEffect, useRef } from 'react';

import type { FormApi } from './form-dialog.js';

/** 与服务端 CodeAvailabilityQuery 的 type 枚举逐字对应。 */
export type CodeAvailabilityType =
  | 'warehouse'
  | 'shift'
  | 'unit'
  | 'category'
  | 'bizDictEntry';

export interface CodeCheckTarget {
  readonly type: CodeAvailabilityType;
  readonly code: string;
  /** 编辑时排除自己；新建不传。 */
  readonly excludeId?: string;
  /** 只有字典条目的编码是在类型内唯一。 */
  readonly dictType?: string;
}

function pathOf(target: CodeCheckTarget): string {
  const search = new URLSearchParams();
  search.set('type', target.type);
  search.set('code', target.code);
  if (target.excludeId !== undefined) search.set('excludeId', target.excludeId);
  if (target.dictType !== undefined) search.set('dictType', target.dictType);
  return `code-availability?${search.toString()}`;
}

async function isAvailable(
  api: ApiClient,
  target: CodeCheckTarget,
): Promise<boolean> {
  const result = await api.request<{ available: boolean }>({
    path: pathOf(target),
  });
  // 只有端点明确回「已占用」才挡保存；形状不对时按失败处理，退回提交后的服务端查重。
  return result.available !== false;
}

/**
 * 返回一个失焦回调：查重后把提示写到指定字段下面；请求失败时什么都不做，
 * 让保存照常发出、由提交后的服务端查重兜底。
 *
 * 过期的响应不能覆盖新码：序号挡住同一字段的连续失焦，当前值挡住「改了码还没失焦」。
 */
export function useCodeAvailabilityBlur<V>(
  form: FormApi<V>,
  field: string,
  target: (code: string) => CodeCheckTarget,
): (code: string) => void {
  const api = useApiClient();
  const { t } = useTranslation();
  const sequenceRef = useRef(0);
  const valueRef = useRef('');
  useEffect(() => {
    valueRef.current = String(form.values[field as keyof V] ?? '');
  }, [form.values, field]);

  return useCallback(
    (code: string) => {
      const trimmed = code.trim();
      const current = ++sequenceRef.current;
      if (!trimmed) return;
      void (async () => {
        try {
          const available = await isAvailable(api, target(trimmed));
          if (current !== sequenceRef.current || valueRef.current.trim() !== trimmed)
            return;
          form.setError(field, available ? undefined : t('erp.form.codeTaken'));
        } catch {
          // 网络失败不挡保存：不写红字，退回提交后的服务端规则。
        }
      })();
    },
    [api, t, form, field, target],
  );
}
