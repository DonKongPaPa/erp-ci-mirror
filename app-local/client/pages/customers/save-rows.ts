import type { Translate } from '#components/erp/messages';

import type { CustomersClient } from './client.js';
import type { CustomerFormValues } from './model.js';
import { addressInputOf, contactInputOf } from './model.js';

/** 一次保存里已经写成功的小表行，重试时跳过，避免同一行建两遍。 */
export interface SavedRows {
  readonly contacts: Set<string>;
  readonly addresses: Set<string>;
}

export const emptySavedRows = (): SavedRows => ({
  contacts: new Set(),
  addresses: new Set(),
});

/**
 * 服务端不收嵌套行：档案建好之后逐条写联系人与地址。
 * 任何一行失败都记下它的序号，交给调用方抛部分失败提示 —— 不许静默丢行。
 */
export async function saveRows(
  client: CustomersClient,
  customerId: string,
  values: CustomerFormValues,
  saved: SavedRows,
  t: Translate,
): Promise<readonly string[]> {
  const failed: string[] = [];

  for (const [index, row] of values.contacts.entries()) {
    if (saved.contacts.has(row.key)) continue;
    const label = `${t('customers.contacts')} ${index + 1}`;
    try {
      if (row.id === undefined)
        await client.addContact(customerId, contactInputOf(row));
      else
        await client.updateContact(customerId, row.id, contactInputOf(row));
      saved.contacts.add(row.key);
    } catch {
      failed.push(label);
    }
  }

  for (const [index, row] of values.addresses.entries()) {
    if (saved.addresses.has(row.key)) continue;
    const label = `${t('customers.address.title')} ${index + 1}`;
    try {
      if (row.id === undefined)
        await client.addAddress(customerId, addressInputOf(row));
      else
        await client.updateAddress(customerId, row.id, addressInputOf(row));
      saved.addresses.add(row.key);
    } catch {
      failed.push(label);
    }
  }

  return failed;
}
