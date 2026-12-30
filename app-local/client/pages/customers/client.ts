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

/** 联系人是客户档案自己的表，供应商那侧的行不会出现在这里。 */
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

export interface Address {
  readonly id: string;
  readonly address: string;
  readonly isDefault: boolean;
  readonly status: 'active' | 'inactive';
  readonly createdAt: string;
  readonly updatedAt: string;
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

export interface CustomerRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly phone: string | null;
  readonly email: string | null;
  readonly group: string | null;
  readonly salesperson: PersonRef | null;
  readonly primaryContact: PrimaryContact | null;
  /** 复刻补齐第 2 条：字典名称（服务端把码换成名称，码缺失时回码）。 */
  readonly source: string | null;
  readonly level: string | null;
  readonly followUpStatus: string | null;
  readonly lastContactAt: string | null;
  /** RS-CUS-009：行末设置的状态；null 表示未设置。 */
  readonly hiddenFromMall: boolean | null;
  readonly isRecommended: boolean | null;
  /** 服务端只在会话有 salesOrders.view 时回这个键；没有权限时不存在。 */
  readonly relatedOrderCount?: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CustomerDetail {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly entity: Entity;
  readonly group: string | null;
  readonly salesperson: PersonRef | null;
  readonly note: string | null;
  readonly tradeType: string | null;
  readonly alias: string | null;
  readonly website: string | null;
  readonly sourceCode: string | null;
  readonly levelCode: string | null;
  readonly sizeCode: string | null;
  readonly tagCodes: readonly string[] | null;
  readonly legalPerson: string | null;
  readonly followUpStatusCode: string | null;
  readonly customFields: readonly CustomField[] | null;
  readonly lastContactAt: string | null;
  readonly files: readonly DocFile[];
  readonly contacts: readonly Contact[];
  readonly addresses: readonly Address[];
  /** RS-CUS-022：新建人只有标识与姓名。 */
  readonly createdBy: PersonRef | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** 只有写端点的回包才有：新建是否挂到已有实体、该实体是否也是供应商、改实体是否同时改了供应商。 */
  readonly linkedExistingEntity?: boolean;
  readonly linkedEntityIsSupplier?: boolean;
  readonly sharedWithSupplier?: boolean;
  /** 详情端点也回这个布尔；只回答另一侧档案是否存在，不含另一侧字段。 */
  readonly alsoSupplier?: boolean;
  /** RS-CUS-009：行末设置的状态；null 表示未设置。 */
  readonly hiddenFromMall: boolean | null;
  readonly isRecommended: boolean | null;
  /** RS-CUS-013：绑定百卓账号的外部标识，历史记录，不是凭据。 */
  readonly legacyAccount: string | null;
}

/** R-028 售后加片：只持 customers.viewContacts 时的裁剪形状（服务端 CustomerNarrowRowSchema）。 */
export interface CustomerNarrowContact {
  readonly name: string;
  readonly title: string | null;
  readonly phone: string | null;
  readonly email: string | null;
}

export interface CustomerNarrowAddress {
  readonly address: string;
}

export interface CustomerNarrowRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly contacts: readonly CustomerNarrowContact[];
  readonly addresses: readonly CustomerNarrowAddress[];
}

export type CustomerListItem = CustomerRow | CustomerNarrowRow;

export interface CustomField {
  readonly name: string;
  readonly value: string;
}

export interface CreateCustomerInput {
  readonly name?: string;
  readonly entityId?: string;
  readonly entityType?: 'company' | 'person';
  readonly taxId?: string | null;
  readonly address?: string | null;
  readonly phone?: string | null;
  readonly email?: string | null;
  readonly group?: string | null;
  readonly note?: string | null;
  readonly salespersonUserId?: string | null;
  readonly tradeType?: string | null;
  readonly alias?: string | null;
  readonly website?: string | null;
  readonly sourceCode?: string | null;
  readonly levelCode?: string | null;
  readonly sizeCode?: string | null;
  readonly tagCodes?: readonly string[] | null;
  readonly legalPerson?: string | null;
  readonly followUpStatusCode?: string | null;
  readonly legacyAccount?: string | null;
  readonly customFields?: readonly CustomField[] | null;
  readonly fileIds?: readonly string[];
}

export interface UpdateCustomerInput {
  readonly name?: string;
  readonly taxId?: string | null;
  readonly address?: string | null;
  readonly phone?: string | null;
  readonly email?: string | null;
  readonly group?: string | null;
  readonly note?: string | null;
  readonly salespersonUserId?: string | null;
  readonly tradeType?: string | null;
  readonly alias?: string | null;
  readonly website?: string | null;
  readonly sourceCode?: string | null;
  readonly levelCode?: string | null;
  readonly sizeCode?: string | null;
  readonly tagCodes?: readonly string[] | null;
  readonly legalPerson?: string | null;
  readonly followUpStatusCode?: string | null;
  readonly legacyAccount?: string | null;
  readonly customFields?: readonly CustomField[] | null;
  readonly fileIds?: readonly string[];
  /** RS-CUS-009：只发要改的那一个键。 */
  readonly hiddenFromMall?: boolean | null;
  readonly isRecommended?: boolean | null;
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

export interface AddressInput {
  readonly address: string;
  readonly isDefault?: boolean;
}

export interface AddressUpdateInput {
  readonly address?: string;
  readonly isDefault?: boolean;
  readonly status?: 'active' | 'inactive';
}

/** R-096 第二批 / R-138 补记 A：客户详情窄读的一行（收款/开票五列，出库另有 warehouses）。 */
export interface CustomerLedgerEntry {
  readonly docNo: string;
  readonly date: string;
  readonly amount: number;
  readonly isRefund?: boolean;
  readonly remark: string;
}

/** 出库记录页签用到的那几列（列表行的子集）。 */
export interface StockLedgerRow {
  readonly id: string;
  readonly docNo: string;
  readonly docDate?: string | null;
  readonly payableTotal?: number | null;
  readonly handler: { readonly userId: string; readonly name: string } | null;
  readonly warehouses?: readonly { readonly id: string; readonly name: string }[];
}

/** 编码不进请求体（服务端剥掉）；客户也没有 status，停用不是客户的概念。 */
export class CustomersClient {
  constructor(private readonly api: ApiClient) {}

  list(query: Readonly<Record<string, string | number | undefined>>): Promise<EntityPage<CustomerRow>> {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== '') search.set(key, String(value));
    }
    return this.api.request<EntityPage<CustomerRow>>({
      path: `customers?${search.toString()}`,
    });
  }

  get(id: string): Promise<CustomerDetail> {
    return this.api.request<CustomerDetail>({
      path: `customers/${encodeURIComponent(id)}`,
    });
  }

  create(input: CreateCustomerInput): Promise<CustomerDetail> {
    return this.api.request<CustomerDetail>({
      path: 'customers',
      method: 'POST',
      json: input,
    });
  }

  update(id: string, input: UpdateCustomerInput): Promise<CustomerDetail> {
    return this.api.request<CustomerDetail>({
      path: `customers/${encodeURIComponent(id)}`,
      method: 'PATCH',
      json: input,
    });
  }

  addContact(id: string, input: ContactInput): Promise<Contact> {
    return this.api.request<Contact>({
      path: `customers/${encodeURIComponent(id)}/contacts`,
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
      path: `customers/${encodeURIComponent(id)}/contacts/${encodeURIComponent(contactId)}`,
      method: 'PATCH',
      json: input,
    });
  }

  /** P0：删联系人。服务端按 ownerId 限定；成功回 204，没有回包。 */
  removeContact(id: string, contactId: string): Promise<void> {
    return this.api.request<void>({
      path: `customers/${encodeURIComponent(id)}/contacts/${encodeURIComponent(contactId)}`,
      method: 'DELETE',
    });
  }

  addAddress(id: string, input: AddressInput): Promise<Address> {
    return this.api.request<Address>({
      path: `customers/${encodeURIComponent(id)}/addresses`,
      method: 'POST',
      json: input,
    });
  }

  updateAddress(
    id: string,
    addressId: string,
    input: AddressUpdateInput,
  ): Promise<Address> {
    return this.api.request<Address>({
      path: `customers/${encodeURIComponent(id)}/addresses/${encodeURIComponent(addressId)}`,
      method: 'PATCH',
      json: input,
    });
  }

  /** P0：删交货地址。服务端按 customerId 限定；成功回 204，没有回包。 */
  removeAddress(id: string, addressId: string): Promise<void> {
    return this.api.request<void>({
      path: `customers/${encodeURIComponent(id)}/addresses/${encodeURIComponent(addressId)}`,
      method: 'DELETE',
    });
  }
}
