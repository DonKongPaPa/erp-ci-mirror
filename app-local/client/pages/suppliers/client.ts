import type { ApiClient } from '@nocobase/app-client';
import type { DocFile } from '#components/erp/doc-files';
import type { EntityPage } from '#components/erp/list-state';

/** 服务端的窄人员选项：只有标识与姓名，没有邮箱、手机号。 */
export interface PersonRef {
  readonly userId: string;
  readonly name: string | null;
}

export interface PrimaryContact {
  readonly name: string;
  readonly phone: string | null;
  readonly title: string | null;
}

/** 联系人是供应商档案自己的表，客户那侧的行不会出现在这里。 */
export interface Contact {
  readonly id: string;
  readonly name: string;
  readonly title: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly isPrimary: boolean;
  readonly socialMediaType: string | null;
  readonly socialAccount: string | null;
  readonly department: string | null;
  readonly decisionRole: string | null;
}

export interface Entity {
  readonly id: string;
  readonly name: string;
  readonly entityType: string;
  readonly unifiedCreditCode: string | null;
  readonly registeredAddress: string | null;
  readonly phone: string | null;
  readonly email: string | null;
}

export interface SupplierRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly phone: string | null;
  readonly email: string | null;
  readonly group: string | null;
  readonly buyer: PersonRef | null;
  readonly primaryContact: PrimaryContact | null;
  readonly status: 'active' | 'inactive';
  /** RS-PUR-012 / RS-PUR-007：绑定账号列与行末状态标记；null 表示未设置。 */
  readonly legacyAccount: string | null;
  readonly hiddenFromMall: boolean | null;
  readonly isRecommended: boolean | null;
  /** 服务端只在会话有 purchaseOrders.view 时回这个键；没有权限时不存在。 */
  readonly relatedOrderCount?: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SupplierDetail {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly entity: Entity;
  readonly group: string | null;
  readonly buyer: PersonRef | null;
  readonly payeeAccountNo: string | null;
  readonly payeeBankName: string | null;
  readonly payeeBankCode: string | null;
  readonly note: string | null;
  readonly status: 'active' | 'inactive';
  // 复刻补齐（第三批，R-015）：法人姓名、自定义字段与附件窄视图。
  readonly legalPerson: string | null;
  readonly legacyAccount: string | null;
  readonly hiddenFromMall: boolean | null;
  readonly isRecommended: boolean | null;
  readonly customFields: readonly CustomField[] | null;
  readonly files: readonly DocFile[];
  readonly contacts: readonly Contact[];
  readonly createdAt: string;
  readonly updatedAt: string;
  /** 只有写端点的回包才有：新建是否挂到已有实体、该实体是否也是客户、改实体是否同时改了客户。 */
  readonly linkedExistingEntity?: boolean;
  readonly linkedEntityIsCustomer?: boolean;
  readonly sharedWithCustomer?: boolean;
  /** 详情端点也回这个布尔；只回答另一侧档案是否存在，不含另一侧字段。 */
  readonly alsoCustomer?: boolean;
}

export interface CustomField {
  readonly name: string;
  readonly value: string;
}

export interface CreateSupplierInput {
  readonly name?: string;
  readonly entityId?: string;
  readonly entityType?: 'company' | 'person';
  readonly taxId?: string | null;
  readonly address?: string | null;
  readonly phone?: string | null;
  readonly email?: string | null;
  readonly group?: string | null;
  readonly note?: string | null;
  readonly buyerUserId?: string | null;
  readonly payeeAccountNo?: string | null;
  readonly payeeBankName?: string | null;
  readonly payeeBankCode?: string | null;
  readonly legalPerson?: string | null;
  readonly legacyAccount?: string | null;
  readonly customFields?: readonly CustomField[] | null;
  readonly fileIds?: readonly string[];
}

export interface UpdateSupplierInput {
  readonly name?: string;
  readonly taxId?: string | null;
  readonly address?: string | null;
  readonly phone?: string | null;
  readonly email?: string | null;
  readonly group?: string | null;
  readonly note?: string | null;
  readonly buyerUserId?: string | null;
  readonly payeeAccountNo?: string | null;
  readonly payeeBankName?: string | null;
  readonly payeeBankCode?: string | null;
  readonly status?: 'active' | 'inactive';
  readonly legalPerson?: string | null;
  readonly legacyAccount?: string | null;
  /** RS-PUR-007：只发要改的那一个键。 */
  readonly hiddenFromMall?: boolean | null;
  readonly isRecommended?: boolean | null;
  readonly customFields?: readonly CustomField[] | null;
  readonly fileIds?: readonly string[];
}

export interface ContactInput {
  readonly name: string;
  readonly title?: string | null;
  readonly phone?: string | null;
  readonly email?: string | null;
  readonly isPrimary?: boolean;
  readonly socialMediaType?: string | null;
  readonly socialAccount?: string | null;
  readonly department?: string | null;
  readonly decisionRole?: string | null;
}

/** 编码不进请求体（服务端剥掉）；供应商保留状态，停用是 PATCH 的一个字段。 */
export class SuppliersClient {
  constructor(private readonly api: ApiClient) {}

  list(query: Readonly<Record<string, string | number | undefined>>): Promise<EntityPage<SupplierRow>> {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== '') search.set(key, String(value));
    }
    return this.api.request<EntityPage<SupplierRow>>({
      path: `suppliers?${search.toString()}`,
    });
  }

  get(id: string): Promise<SupplierDetail> {
    return this.api.request<SupplierDetail>({
      path: `suppliers/${encodeURIComponent(id)}`,
    });
  }

  create(input: CreateSupplierInput): Promise<SupplierDetail> {
    return this.api.request<SupplierDetail>({
      path: 'suppliers',
      method: 'POST',
      json: input,
    });
  }

  update(id: string, input: UpdateSupplierInput): Promise<SupplierDetail> {
    return this.api.request<SupplierDetail>({
      path: `suppliers/${encodeURIComponent(id)}`,
      method: 'PATCH',
      json: input,
    });
  }

  addContact(id: string, input: ContactInput): Promise<Contact> {
    return this.api.request<Contact>({
      path: `suppliers/${encodeURIComponent(id)}/contacts`,
      method: 'POST',
      json: input,
    });
  }

  updateContact(
    id: string,
    contactId: string,
    input: ContactInput,
  ): Promise<Contact> {
    return this.api.request<Contact>({
      path: `suppliers/${encodeURIComponent(id)}/contacts/${encodeURIComponent(contactId)}`,
      method: 'PATCH',
      json: input,
    });
  }

  /** P0：删联系人。服务端按 ownerId 限定；成功回 204，没有回包。 */
  removeContact(id: string, contactId: string): Promise<void> {
    return this.api.request<void>({
      path: `suppliers/${encodeURIComponent(id)}/contacts/${encodeURIComponent(contactId)}`,
      method: 'DELETE',
    });
  }
}
