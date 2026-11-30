/**
 * 筛选行里的往来单位下拉。值从地址栏进来时（比如从客户详情的「关联订单」跳转过来），
 * 选项列表里往往没有这一项，`SelectFilter` 会把裸 id 画给用户。这里把当前选中的那个 id
 * 用该侧的选项接口解析成名称：只取第一页里找，不为一个 chip 拉全量；解析结果按 id
 * 缓存在会话内，同一个 id 不重复请求；选项列表已经覆盖当前值时不发请求。
 * 会话没有那一侧的读权限（403）或这一项不在第一页里时，回落成「客户/供应商 + 短编号」，
 * 不报错、不空屏。
 */
import { useApiClient } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useEffect, useState, type ReactElement } from 'react';

import { SelectFilter, type FilterOption } from './list-page.js';
import type { EntityPage } from './list-state.js';

/** 往来单位选项接口回的这一项：只回 id / 编码 / 名称。 */
interface PartnerOptionRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

/** 选项接口的 pageSize 上限是 100（往来单位查询 schema 的口径），一页即止。 */
const LOOKUP_PAGE_SIZE = 100;

/**
 * 会话内的 id → 名称缓存：存进行中的 Promise，同时挂载的两颗 chip 只发一次请求；
 * 拿到名称就存名称，取不到（无权限、不在第一页）就存 null，不再重试。
 */
const resolved = new Map<string, Promise<string | null>>();

function partnerName(
  api: ReturnType<typeof useApiClient>,
  kind: 'customer' | 'supplier',
  id: string,
): Promise<string | null> {
  const key = `${kind}:${id}`;
  let pending = resolved.get(key);
  if (!pending) {
    pending = api
      .request<EntityPage<PartnerOptionRow>>({
        path: `${kind === 'supplier' ? 'suppliers/options' : 'customers/options'}?page=1&pageSize=${LOOKUP_PAGE_SIZE}`,
      })
      .then(
        (page) => page.items.find((row) => row.id === id)?.name ?? null,
        () => null,
      );
    resolved.set(key, pending);
  }
  return pending;
}

/** 当前值不在选项里时解析一次；`enabled` 为假（空值或选项已覆盖）不发请求。 */
function usePartnerName(
  kind: 'customer' | 'supplier',
  id: string,
  enabled: boolean,
): string | null | undefined {
  const api = useApiClient();
  const [found, setFound] = useState<{
    id: string;
    name: string | null;
  }>();
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void partnerName(api, kind, id).then((name) => {
      if (live) setFound({ id, name });
    });
    return () => {
      live = false;
    };
  }, [api, kind, id, enabled]);
  // 值换走之后、新的一次解析回来之前，沿用控件的裸值，不把旧名称画到新 id 上。
  return found?.id === id ? found.name : undefined;
}

export function PartnerFilter({
  kind,
  label,
  value,
  options,
  onChange,
}: {
  readonly kind: 'customer' | 'supplier';
  readonly label: string;
  readonly value: string;
  readonly options: readonly FilterOption[];
  readonly onChange: (value: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  const missing =
    value !== '' && !options.some((option) => option.value === value);
  const name = usePartnerName(kind, value, missing);
  let shown = options;
  if (missing) {
    const fallback = `${t(`partners.kind.${kind}`)} ${value.slice(0, 8)}`;
    shown = [
      ...options,
      {
        value,
        // 与表单的 `withKnownChoices` 同一口径：补的是当前值的显示，不是新的可选项。
        disabled: true,
        label: name === undefined ? value : (name ?? fallback),
      },
    ];
  }
  return (
    <SelectFilter
      label={label}
      value={value}
      options={shown}
      onChange={onChange}
    />
  );
}
