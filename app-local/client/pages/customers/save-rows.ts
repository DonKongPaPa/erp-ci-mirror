import type { Translate } from '#components/erp/messages';

import type { CustomerDetail, CustomersClient } from './client.js';
import type { CustomerFormValues } from './model.js';
import { addressInputOf, contactInputOf } from './model.js';

/** 一次保存里已经写成功的小表行，重试时跳过，避免同一行建两遍、删两遍。 */
export interface SavedRows {
  readonly contacts: Set<string>;
  readonly addresses: Set<string>;
  /** 删除成功的服务端 id；重试时不再对同一行发 DELETE。 */
  readonly removedContacts: Set<string>;
  readonly removedAddresses: Set<string>;
}

export const emptySavedRows = (): SavedRows => ({
  contacts: new Set(),
  addresses: new Set(),
  removedContacts: new Set(),
  removedAddresses: new Set(),
});

/**
 * 服务端不收嵌套行：档案建好之后逐条写联系人与地址。
 * 编辑时表单里没有了的已有行就是删除 —— 先按服务端 id 发 DELETE，再写新增与修改，
 * 这样「删主联系人 / 删默认地址」与「把另一行设为主 / 默认」在同一拍里也有确定结果。
 * 任何一行失败都记下它的序号，交给调用方抛部分失败提示 —— 不许静默丢行。
 */
export async function saveRows(
  client: CustomersClient,
  customerId: string,
  values: CustomerFormValues,
  saved: SavedRows,
  t: Translate,
  original?: CustomerDetail,
): Promise<readonly string[]> {
  const keptContactIds = new Set(
    values.contacts.flatMap((row) => (row.id === undefined ? [] : [row.id])),
  );
  const keptAddressIds = new Set(
    values.addresses.flatMap((row) => (row.id === undefined ? [] : [row.id])),
  );
  // 标签用原详情的行号：表单里已被删掉的行没有可用的表单下标。
  const removedContacts = (original?.contacts ?? [])
    .map((row, index) => ({ row, label: `${t('customers.contacts')} ${index + 1}` }))
    .filter(({ row }) => !keptContactIds.has(row.id) && !saved.removedContacts.has(row.id));
  const removedAddresses = (original?.addresses ?? [])
    .map((row, index) => ({ row, label: `${t('customers.address.title')} ${index + 1}` }))
    .filter(({ row }) => !keptAddressIds.has(row.id) && !saved.removedAddresses.has(row.id));

  // 没有要删的行时不要先 await 一个空数组：那会让新增 / 修改落到下一个微任务，
  // 破坏「一次保存里各行同步发出」的既有约定（并发测试按这个口径守）。
  const failures: string[] = [];
  if (removedContacts.length > 0 || removedAddresses.length > 0) {
    const removalOutcomes = await Promise.all([
      ...removedContacts.map(async ({ row, label }): Promise<string | undefined> => {
        try {
          await client.removeContact(customerId, row.id);
          saved.removedContacts.add(row.id);
          return undefined;
        } catch {
          return label;
        }
      }),
      ...removedAddresses.map(async ({ row, label }): Promise<string | undefined> => {
        try {
          await client.removeAddress(customerId, row.id);
          saved.removedAddresses.add(row.id);
          return undefined;
        } catch {
          return label;
        }
      }),
    ]);
    failures.push(...removalOutcomes.filter((label): label is string => label !== undefined));
  }

  const contactTasks = values.contacts.map(async (row, index): Promise<string | undefined> => {
    if (saved.contacts.has(row.key)) return undefined;
    const label = `${t('customers.contacts')} ${index + 1}`;
    try {
      if (row.id === undefined)
        await client.addContact(customerId, contactInputOf(row));
      else
        await client.updateContact(customerId, row.id, contactInputOf(row));
      saved.contacts.add(row.key);
      return undefined;
    } catch {
      return label;
    }
  });

  const addressTasks = values.addresses.map(async (row, index): Promise<string | undefined> => {
    if (saved.addresses.has(row.key)) return undefined;
    const label = `${t('customers.address.title')} ${index + 1}`;
    try {
      if (row.id === undefined)
        await client.addAddress(customerId, addressInputOf(row));
      else
        await client.updateAddress(customerId, row.id, addressInputOf(row));
      saved.addresses.add(row.key);
      return undefined;
    } catch {
      return label;
    }
  });

  // Promise.all 保持入参顺序：先联系人、地址，按原下标回填，
  // 不靠完成先后 push，失败列表不会因并发乱序；删除失败排在前面。
  const outcomes = await Promise.all([...contactTasks, ...addressTasks]);
  return [...failures, ...outcomes.filter((label): label is string => label !== undefined)];
}
