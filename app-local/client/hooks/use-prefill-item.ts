import { useApiClient } from '@nocobase/app-client';
import { useEffect, useState } from 'react';

import type { Item } from '../pages/items/client.js';

/**
 * RS-ITM-015 验收③：新建页带 `?itemId=` 时把这一件物品读出来，给表单的明细行设初值。
 *
 * 只认在用的物品：停用、不存在、无读权限或读失败都当作「没有预填」，不报错、不打断建单。
 * 读这一件是必要的 —— 明细行只存 `itemId`，下拉里的编号 / 名称与行内的单位都要靠这条记录
 * 才能在列表里没有它时也显示出来（列表最多翻十页，未必含这一件）。
 */
export function usePrefillItem(itemId: string, enabled: boolean): Item | undefined {
  const api = useApiClient();
  const [item, setItem] = useState<Item>();

  useEffect(() => {
    if (!enabled || itemId === '') return;
    const controller = new AbortController();
    void api
      .request<Item>({
        path: `items/${encodeURIComponent(itemId)}`,
        signal: controller.signal,
      })
      .then((found) => {
        if (!controller.signal.aborted)
          setItem(found.status === 'active' ? found : undefined);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [api, itemId, enabled]);

  return item;
}
