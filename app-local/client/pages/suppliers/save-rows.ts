import type { Translate } from '#components/erp/messages';

import type { SuppliersClient } from './client.js';
import type { SupplierFormValues } from './model.js';
import { contactInputOf } from './model.js';

/** 一次保存里已经写成功的小表行，重试时跳过，避免同一行建两遍。 */
export interface SavedRows {
  readonly contacts: Set<string>;
}

export const emptySavedRows = (): SavedRows => ({
  contacts: new Set(),
});

/**
 * 服务端不收嵌套行：档案建好之后逐条写联系人（供应商没有交货地址）。
 * 任何一行失败都记下它的序号，交给调用方抛部分失败提示 —— 不许静默丢行。
 */
export async function saveRows(
  client: SuppliersClient,
  supplierId: string,
  values: SupplierFormValues,
  saved: SavedRows,
  t: Translate,
): Promise<readonly string[]> {
  const failed: string[] = [];

  for (const [index, row] of values.contacts.entries()) {
    if (saved.contacts.has(row.key)) continue;
    const label = `${t('suppliers.contacts')} ${index + 1}`;
    try {
      if (row.id === undefined)
        await client.addContact(supplierId, contactInputOf(row));
      else
        await client.updateContact(supplierId, row.id, contactInputOf(row));
      saved.contacts.add(row.key);
    } catch {
      failed.push(label);
    }
  }

  return failed;
}
