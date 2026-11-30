/**
 * R-096 第五片：新档案详情端点的窄映射。
 *
 * 客户与供应商详情把实体信息、联系人、交货地址分开放；旧适配层的详情把它们摊平。
 * 订单、报价、出入库选单位后的自动带出只需要这三列，统一在这里映射，
 * 不在每个页面各写一份「联系人 / 电话 / 地址」的取法。
 */
export interface PartyAutofill {
  readonly contactName: string | null;
  readonly phone: string | null;
  readonly address: string | null;
}

interface PartyDetailForAutofill {
  readonly entity: {
    readonly phone?: string | null;
    readonly registeredAddress?: string | null;
  };
  readonly contacts?: readonly {
    readonly name: string;
    readonly isPrimary?: boolean;
  }[];
}

/** 详情端点路径：有类型的引用按单据侧查，不回退到另一侧。 */
export function partyDetailPath(kind: 'customer' | 'supplier', id: string): string {
  return `${kind === 'supplier' ? 'suppliers' : 'customers'}/${encodeURIComponent(id)}`;
}

/** 选项端点路径：只回 id / code / name，不为带出字段改宽。 */
export function partyOptionsPath(kind: 'customer' | 'supplier'): string {
  return kind === 'supplier' ? 'suppliers/options' : 'customers/options';
}

export function partyAutofillOf(detail: PartyDetailForAutofill): PartyAutofill {
  const contacts = detail.contacts ?? [];
  const primary = contacts.find((contact) => contact.isPrimary === true) ?? contacts[0];
  return {
    contactName: primary?.name ?? null,
    phone: detail.entity.phone ?? null,
    address: detail.entity.registeredAddress ?? null,
  };
}
