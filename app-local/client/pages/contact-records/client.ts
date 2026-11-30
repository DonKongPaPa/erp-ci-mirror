import type { ApiClient } from '@nocobase/app-client';

/** 复刻补齐第 3 条：联系记录的窄类型；读侧没有 createdById。 */
export interface ContactCustomerRef {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly groupCode: string | null;
  readonly levelCode: string | null;
  readonly salesperson: { readonly userId: string; readonly name: string | null } | null;
}

export interface ContactRecordRow {
  readonly id: string;
  readonly customerId: string;
  readonly contactAt: string;
  readonly nextContactAt: string | null;
  readonly methodCode: string | null;
  readonly contactPerson: string | null;
  readonly content: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly customer: ContactCustomerRef;
  readonly addUserName: string | null;
}

export interface FollowUpRow {
  readonly customer: ContactCustomerRef;
  readonly contactAt: string | null;
  readonly nextContactDate: string | null;
  readonly content: string | null;
}

export interface ContactReportRow {
  readonly customerCode: string;
  readonly customerName: string;
  readonly groupCode: string | null;
  readonly levelCode: string | null;
  readonly salespersonName: string | null;
  readonly addUserName: string | null;
  readonly contactAt: string;
  readonly methodCode: string | null;
  readonly contactPerson: string | null;
  readonly content: string;
}

export interface CreateContactRecordInput {
  readonly contactAt: string;
  readonly nextContactAt?: string | null;
  readonly methodCode?: string | null;
  readonly contactPerson?: string | null;
  readonly content: string;
}

/** 建联系记录只有一个写端点；列表走 useEntityList 的地址栏查询。 */
export class ContactRecordsClient {
  constructor(private readonly api: ApiClient) {}

  create(
    customerId: string,
    input: CreateContactRecordInput,
    idempotencyKey: string,
  ): Promise<ContactRecordRow> {
    return this.api.request<ContactRecordRow>({
      path: `customers/${encodeURIComponent(customerId)}/contact-records`,
      method: 'POST',
      json: input,
      // 服务端要求「毫秒时间戳 + UUIDv4」的幂等键；由 useSubmission 统一生成与重放。
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  }
}
