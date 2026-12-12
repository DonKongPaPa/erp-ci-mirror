import type { EntityPage } from '#components/erp/list-state';
import { useListData } from '#hooks/use-list-data';

import type { FormOption } from '#components/erp/form-select';

import type { Entry } from '../biz-dict/client.js';
import type { PersonOption } from '../customers/dictionaries.js';

const PEOPLE_PATH = 'person-options?page=1&pageSize=20';
const GROUP_PATH = 'biz-dict/entries?dictType=supplier_group&pageSize=100';
// P0：供应商联系人小表的社媒类型与决策角色，与客户侧用同一套字典类型。
const SOCIAL_MEDIA_PATH = 'biz-dict/entries?dictType=social_media_type&pageSize=100';
const DECISION_ROLE_PATH = 'biz-dict/entries?dictType=decision_role&pageSize=100';

/**
 * 供应商表单的两本窄字典。采购员沿用往来单位页那份 R-072 人员选项（只有标识与姓名），
 * 不新开全量用户列表；分组取业务字典当前页。读不到时退化成空选项，不挡表单打开。
 */
export function useSupplierDictionaries(enabled: boolean, pending: boolean) {
  const active = enabled && !pending;
  const people = useListData<EntityPage<PersonOption>>(PEOPLE_PATH, { active, retry: 1 });
  const groups = useListData<EntityPage<Entry>>(GROUP_PATH, { active, retry: 1 });
  const socialMediaTypes = useListData<EntityPage<Entry>>(SOCIAL_MEDIA_PATH, {
    active,
    retry: 1,
  });
  const decisionRoles = useListData<EntityPage<Entry>>(DECISION_ROLE_PATH, {
    active,
    retry: 1,
  });
  const reads = [people, groups, socialMediaTypes, decisionRoles];
  return {
    people: people.data?.items ?? [],
    groups: groups.data?.items ?? [],
    // 只列在用项；读不到时退化成空列表，不挡表单打开。
    socialMediaTypes: (socialMediaTypes.data?.items ?? [])
      .filter((entry) => entry.status === 'active'),
    decisionRoles: (decisionRoles.data?.items ?? [])
      .filter((entry) => entry.status === 'active'),
    error: reads.map((read) => read.error).find((error) => error !== undefined),
    // 读不到时仍给空选项，不挡表单打开；重试由调用方的提示按钮触发。
    reload: () => {
      for (const read of reads) read.reload();
    },
    loading: reads.some((read) => read.loading),
  };
}

export interface SupplierDictionaries {
  readonly people: readonly PersonOption[];
  readonly groups: readonly Entry[];
  readonly socialMediaTypes: readonly Entry[];
  readonly decisionRoles: readonly Entry[];
  readonly error: unknown;
  readonly reload: () => void;
}

const NONE = '';

/** 表单里的下拉选项：第一项是「未选择」，分组过滤掉已停用的。 */
export function supplierOptions(
  dictionaries: SupplierDictionaries,
  currentGroup: string,
  t: (key: string) => string,
): { groups: readonly FormOption[]; people: readonly FormOption[] } {
  const none: FormOption = { value: NONE, label: t('suppliers.form.noSelection') };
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

/** 联系人小表的两个字典下拉：第一项是「未选择」。 */
export function supplierContactOptions(
  dictionaries: SupplierDictionaries,
  t: (key: string) => string,
): {
  readonly socialMediaTypes: readonly FormOption[];
  readonly decisionRoles: readonly FormOption[];
} {
  const none: FormOption = { value: NONE, label: t('suppliers.form.noSelection') };
  return {
    socialMediaTypes: [
      none,
      ...dictionaries.socialMediaTypes.map((entry) => ({
        value: entry.code,
        label: entry.name,
      })),
    ],
    decisionRoles: [
      none,
      ...dictionaries.decisionRoles.map((entry) => ({
        value: entry.code,
        label: entry.name,
      })),
    ],
  };
}

/** 详情里把分组码显示成名称；字典没有这一项时回落到码。 */
export function useSupplierGroupName(
  code: string | null | undefined,
  enabled: boolean,
): string | null {
  const groups = useListData<EntityPage<Entry>>(GROUP_PATH, {
    active: enabled && code !== null && code !== undefined,
  });
  return groups.data?.items.find((entry) => entry.code === code)?.name ?? code ?? null;
}
