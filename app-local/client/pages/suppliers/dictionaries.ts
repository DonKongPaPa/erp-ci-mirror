import type { EntityPage } from '#components/erp/list-state';
import { useListData } from '#hooks/use-list-data';

import type { Entry } from '../biz-dict/client.js';
import type { PersonOption } from '../customers/dictionaries.js';
import type { FormOption } from '../items/form-parts.js';

const PEOPLE_PATH = 'person-options?page=1&pageSize=20';
const GROUP_PATH = 'biz-dict/entries?dictType=supplier_group&pageSize=100';

/**
 * 供应商表单的两本窄字典。采购员沿用往来单位页那份 R-072 人员选项（只有标识与姓名），
 * 不新开全量用户列表；分组取业务字典当前页。读不到时退化成空选项，不挡表单打开。
 */
export function useSupplierDictionaries(enabled: boolean, pending: boolean) {
  const active = enabled && !pending;
  const people = useListData<EntityPage<PersonOption>>(PEOPLE_PATH, { active });
  const groups = useListData<EntityPage<Entry>>(GROUP_PATH, { active });
  return {
    people: people.data?.items ?? [],
    groups: groups.data?.items ?? [],
    loading: people.loading || groups.loading,
  };
}

export interface SupplierDictionaries {
  readonly people: readonly PersonOption[];
  readonly groups: readonly Entry[];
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
