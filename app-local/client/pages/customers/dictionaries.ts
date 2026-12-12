import type { EntityPage } from '#components/erp/list-state';
import { useListData } from '#hooks/use-list-data';

import type { Entry } from '../biz-dict/client.js';
import type { FormOption } from '../items/form-parts.js';

/** R-072 人员选项：person-options 只回标识、姓名与部门，没有邮箱、手机号、工号。 */
export interface PersonOption {
  readonly userId: string;
  readonly name: string | null;
  readonly departmentId: string | null;
  readonly departmentName: string | null;
}

const PEOPLE_PATH = 'person-options?page=1&pageSize=20';
const GROUP_PATH = 'biz-dict/entries?dictType=customer_group&pageSize=100';
/** RS-CUS-018：交货地址下拉引用 delivery_address 字典（R-072 已建该类型，不预录值）。 */
const DELIVERY_ADDRESS_PATH = 'biz-dict/entries?dictType=delivery_address&pageSize=100';

/**
 * 客户表单的两本窄字典。销售员沿用往来单位页那份 R-072 人员选项（只有标识与姓名），
 * 不新开全量用户列表；分组取业务字典当前页。读不到时退化成空选项，不挡表单打开。
 */
export function useCustomerDictionaries(enabled: boolean, pending: boolean) {
  const active = enabled && !pending;
  const people = useListData<EntityPage<PersonOption>>(PEOPLE_PATH, { active, retry: 1 });
  const groups = useListData<EntityPage<Entry>>(GROUP_PATH, { active, retry: 1 });
  const deliveryAddresses = useListData<EntityPage<Entry>>(DELIVERY_ADDRESS_PATH, { active, retry: 1 });
  const replica = useCustomerReplicaDictionaries(enabled, pending);
  const reads = [people, groups, deliveryAddresses, replica];
  return {
    people: people.data?.items ?? [],
    groups: groups.data?.items ?? [],
    // RS-CUS-018：只列在用项，读不到时退化成空列表，不挡表单打开。
    deliveryAddresses: (deliveryAddresses.data?.items ?? [])
      .filter((entry) => entry.status === 'active'),
    replica: replica.byType,
    error: reads.map((read) => read.error).find((error) => error !== undefined),
    reload: () => {
      for (const read of reads) read.reload();
    },
    loading: people.loading || groups.loading || replica.loading || deliveryAddresses.loading,
  };
}

export interface CustomerDictionaries {
  readonly people: readonly PersonOption[];
  readonly groups: readonly Entry[];
  readonly deliveryAddresses: readonly Entry[];
  readonly replica: Record<CustomerReplicaDictType, readonly Entry[]>;
  /** 读不到时仍给空选项，但调用方要把「这是旧的/空的」说出来。 */
  readonly error: unknown;
  readonly reload: () => void;
}

const NONE = '';

/** 表单里的下拉选项：第一项是「未选择」，分组过滤掉已停用的。 */
export function customerOptions(
  dictionaries: CustomerDictionaries,
  currentGroup: string,
  t: (key: string) => string,
): { groups: readonly FormOption[]; people: readonly FormOption[] } {
  const none: FormOption = { value: NONE, label: t('customers.form.noSelection') };
  return {
    groups: [
      none,
      ...dictionaries.groups
        .filter(
          (entry) => entry.status === 'active' || entry.code === currentGroup,
        )
        .map((entry) => ({ value: entry.code, label: entry.name })),
    ],
    people: [
      none,
      ...dictionaries.people.map((person) => ({
        value: person.userId,
        label: person.name ?? person.userId,
      })),
    ],
  };
}

/** 详情里把分组码显示成名称；字典没有这一项时回落到码。 */
export function useCustomerGroupName(
  code: string | null | undefined,
  enabled: boolean,
): string | null {
  const groups = useListData<EntityPage<Entry>>(GROUP_PATH, {
    active: enabled && code !== null && code !== undefined,
  });
  return groups.data?.items.find((entry) => entry.code === code)?.name ?? code ?? null;
}


/** 复刻补齐第 1 条：客户与联系人新增的八类字典，沿用同一张 bizDict 表。 */
export const CUSTOMER_REPLICA_DICT_TYPES = [
  'trade_type',
  'customer_source',
  'customer_level',
  'company_scale',
  'customer_tag',
  'follow_up_status',
  'social_media_type',
  'decision_role',
] as const;
export type CustomerReplicaDictType = (typeof CUSTOMER_REPLICA_DICT_TYPES)[number];

const DICT_PATH = (dictType: CustomerReplicaDictType): string =>
  `biz-dict/entries?dictType=${dictType}&pageSize=100`;

/** 字典下拉：只列在用项；字典为空时退化成空选项，不挡表单打开。 */
export function useCustomerReplicaDictionaries(enabled: boolean, pending: boolean) {
  const active = enabled && !pending;
  // Hook 必须在顶层无条件调用，不能放进 map 回调里（rules-of-hooks）。
  // 字典类型是定长常量元组，逐项列出，顺序与 CUSTOMER_REPLICA_DICT_TYPES 一致。
  const tradeType = useListData<EntityPage<Entry>>(DICT_PATH('trade_type'), { active, retry: 1 });
  const customerSource = useListData<EntityPage<Entry>>(DICT_PATH('customer_source'), { active, retry: 1 });
  const customerLevel = useListData<EntityPage<Entry>>(DICT_PATH('customer_level'), { active, retry: 1 });
  const customerSize = useListData<EntityPage<Entry>>(DICT_PATH('company_scale'), { active, retry: 1 });
  const customerTag = useListData<EntityPage<Entry>>(DICT_PATH('customer_tag'), { active, retry: 1 });
  const followUpStatus = useListData<EntityPage<Entry>>(DICT_PATH('follow_up_status'), { active, retry: 1 });
  const socialMedia = useListData<EntityPage<Entry>>(DICT_PATH('social_media_type'), { active, retry: 1 });
  const decisionRole = useListData<EntityPage<Entry>>(DICT_PATH('decision_role'), { active, retry: 1 });
  const lists: Record<CustomerReplicaDictType, ReturnType<typeof useListData<EntityPage<Entry>>>> = {
    trade_type: tradeType,
    customer_source: customerSource,
    customer_level: customerLevel,
    company_scale: customerSize,
    customer_tag: customerTag,
    follow_up_status: followUpStatus,
    social_media_type: socialMedia,
    decision_role: decisionRole,
  };
  const byType = Object.fromEntries(
    CUSTOMER_REPLICA_DICT_TYPES.map((dictType) => [
      dictType,
      (lists[dictType].data?.items ?? []).filter((entry) => entry.status === 'active'),
    ]),
  ) as unknown as Record<CustomerReplicaDictType, readonly Entry[]>;
  return {
    byType,
    error: CUSTOMER_REPLICA_DICT_TYPES.map((dictType) => lists[dictType].error)
      .find((error) => error !== undefined),
    reload: () => {
      for (const dictType of CUSTOMER_REPLICA_DICT_TYPES)
        lists[dictType].reload();
    },
    loading: CUSTOMER_REPLICA_DICT_TYPES.some((dictType) => lists[dictType].loading),
  };
}

export function replicaOptions(
  byType: Record<CustomerReplicaDictType, readonly Entry[]>,
  dictType: CustomerReplicaDictType,
  t: (key: string) => string,
): readonly FormOption[] {
  return [
    { value: '', label: t('customers.form.noSelection') },
    ...byType[dictType].map((entry) => ({ value: entry.code, label: entry.name })),
  ];
}
