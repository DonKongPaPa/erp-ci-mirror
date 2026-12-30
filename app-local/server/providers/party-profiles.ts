import { randomUUID } from 'node:crypto';

import type { Application } from '@nocobase/app-server/application';
import {
  databaseManagerToken,
  isUniqueConstraintViolation,
  type DatabaseConnection,
  type DatabaseManager,
} from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';
import type { Knex } from 'knex';

import { recordOperation, type OperationLogInput } from '../helpers/record-operation.js';

import { assertActiveCodes, BizDictRuleError } from './biz-dict.js';
import { codeServiceToken, CODE_PREFIXES, type CodeService } from './codes.js';
import { docFilesToken, DocFileRuleError, type DocFiles, type DocFileView } from './doc-files.js';
import { employeeServiceToken, type EmployeeService } from './employee-service.js';

/**
 * R-096 第二片：客户与供应商两组新端点的读写服务。
 *
 * 三层结构沿用第一片 —— businessEntities（公司信息一份）、customers / suppliers
 * （两张档案）、contacts（联系人按档案归属）、customerAddresses（客户交货地址）。
 * 回包按侧收窄，不带另一侧档案的任何字段：
 * - 客户：编码、客户分组、销售员、备注；没有状态（第五片已删掉暂留列）；
 *   联系人只取 ownerType='customer' 的那一份；交货地址只属于客户。
 * - 供应商：编码、供应商分组、采购员、收款三列、状态；没有交货地址；联系人只取
 *   ownerType='supplier' 的那一份。
 *
 * 自动挂接已有实体的规则与迁移、第一片完全一致：税号都有且相同，或都没有税号时
 * 名称完全相同。只挂接、不覆盖已有实体的信息；同一实体同一侧不能有第二条档案。
 */
export type PartyStatus = 'active' | 'inactive';

export type PartyRuleCode =
  | 'invalid-name'
  | 'not-found'
  | 'entity-not-found'
  | 'entity-conflict'
  | 'invalid-update'
  | 'contact-not-found'
  | 'address-not-found'
  | 'dict-code-invalid'
  | 'person-invalid'
  | 'custom-fields-too-many'
  | 'custom-field-invalid'
  | 'file-invalid'
  | 'entity-args-conflict';

export class PartyRuleError extends Error {
  public constructor(
    readonly code: PartyRuleCode,
    readonly detail?: string,
  ) {
    super(detail ?? `Party rule violated: ${code}`);
    this.name = 'PartyRuleError';
  }
}

function fail(code: PartyRuleCode, detail?: string): never {
  throw new PartyRuleError(code, detail);
}

/** 人员的对外形状只有两列：账号标识与姓名，不含邮箱、工号、部门、用户名。 */
export interface PartyPersonRef {
  readonly userId: string;
  readonly name: string | null;
}

export interface PartyContactRecord {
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

export interface PartyAddressRecord {
  readonly id: string;
  readonly address: string;
  readonly isDefault: boolean;
  readonly status: PartyStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** 实体信息经档案读出，不单独开放 businessEntities。 */
export interface PartyEntityRecord {
  readonly id: string;
  readonly name: string;
  readonly entityType: string;
  readonly unifiedCreditCode: string | null;
  readonly registeredAddress: string | null;
  readonly phone: string | null;
  readonly email: string | null;
}

export interface PartyPrimaryContact {
  readonly name: string;
  readonly phone: string | null;
  readonly title: string | null;
}

export interface CustomerListRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly phone: string | null;
  readonly email: string | null;
  readonly group: string | null;
  readonly salesperson: PartyPersonRef | null;
  readonly primaryContact: PartyPrimaryContact | null;
  /** 复刻补齐第 2 条：字典名称（码缺失时回码）与最近联系时间。 */
  readonly source: string | null;
  readonly level: string | null;
  readonly followUpStatus: string | null;
  readonly lastContactAt: string | null;
  /** RS-CUS-009：行末设置的状态；null 表示未设置。 */
  readonly hiddenFromMall: boolean | null;
  readonly isRecommended: boolean | null;
  /** 只有调用方持有 salesOrders.view 时才查、才回；没有权限时这个键不存在。 */
  readonly relatedOrderCount?: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * R-028 售后加片：只持 customers.viewContacts 时列表与详情共用的裁剪形状。
 * 只有客户标识、编码、名称、联系人的四列与地址；不含任何被裁掉的档案字段。
 */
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

export interface CustomerDetailView {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly entity: PartyEntityRecord;
  readonly group: string | null;
  readonly salesperson: PartyPersonRef | null;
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
  readonly customFields: readonly { readonly name: string; readonly value: string }[] | null;
  readonly lastContactAt: string | null;
  readonly files: readonly DocFileView[];
  readonly contacts: readonly PartyContactRecord[];
  readonly addresses: readonly PartyAddressRecord[];
  /** RS-CUS-022：只回新建人的标识与姓名；邮箱、手机号、工号一概不查。 */
  readonly createdBy: PartyPersonRef | null;
  /** RS-CUS-009：行末设置的状态；null 表示未设置。 */
  readonly hiddenFromMall: boolean | null;
  readonly isRecommended: boolean | null;
  /** RS-CUS-013：绑定账号是外部账号标识的历史记录，不是凭据。 */
  readonly legacyAccount: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly linkedExistingEntity?: boolean;
  readonly linkedEntityIsSupplier?: boolean;
  readonly sharedWithSupplier?: boolean;
  /** 同侧详情也回这个布尔：只说明这家实体是否另有供应商档案，不带另一侧任何字段。 */
  readonly alsoSupplier: boolean;
  readonly nextContactDate: string | null;
}

export interface SupplierListRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly phone: string | null;
  readonly email: string | null;
  readonly group: string | null;
  readonly buyer: PartyPersonRef | null;
  readonly primaryContact: PartyPrimaryContact | null;
  readonly status: PartyStatus;
  /** RS-PUR-012 / RS-PUR-007：列表绑定账号列与行末两项状态标记。 */
  readonly legacyAccount: string | null;
  readonly hiddenFromMall: boolean | null;
  readonly isRecommended: boolean | null;
  /** 只有调用方持有 purchaseOrders.view 时才查、才回；没有权限时这个键不存在。 */
  readonly relatedOrderCount?: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SupplierDetailView {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly entity: PartyEntityRecord;
  readonly group: string | null;
  readonly buyer: PartyPersonRef | null;
  readonly payeeAccountNo: string | null;
  readonly payeeBankName: string | null;
  readonly payeeBankCode: string | null;
  readonly note: string | null;
  readonly status: PartyStatus;
  // 复刻补齐（第三批，R-015）：法人姓名、自定义字段与附件窄视图。
  readonly legalPerson: string | null;
  readonly legacyAccount: string | null;
  readonly hiddenFromMall: boolean | null;
  readonly isRecommended: boolean | null;
  readonly customFields: readonly { readonly name: string; readonly value: string }[] | null;
  readonly files: readonly DocFileView[];
  readonly contacts: readonly PartyContactRecord[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly linkedExistingEntity?: boolean;
  readonly linkedEntityIsCustomer?: boolean;
  readonly sharedWithCustomer?: boolean;
  /** 同侧详情也回这个布尔：只说明这家实体是否另有客户档案，不带另一侧任何字段。 */
  readonly alsoCustomer: boolean;
}

/** 选项端点的窄行：只有标识、编码、名称，不含任何联系方式与人员列。 */
export interface PartyOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface CustomerListQuery {
  readonly q?: string;
  readonly group?: string;
  readonly salesperson?: string;
  /** 复刻补齐第 2 条：四个档案筛选，联系日期按 lastContactAt，含端点。 */
  readonly sourceCode?: string;
  readonly levelCode?: string;
  readonly followUpStatusCode?: string;
  readonly contactFrom?: string;
  readonly contactTo?: string;
  readonly nextContactFrom?: string;
  readonly nextContactTo?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface SupplierListQuery extends CustomerListQuery {
  readonly buyer?: string;
  readonly status?: PartyStatus;
  // 复刻补齐（第三批，R-015）：displayStatus 是 status 的别名；自定义字段两个都给才过滤。
  readonly displayStatus?: PartyStatus;
  readonly customFieldName?: string;
  readonly customFieldValue?: string;
}

export interface PartyOptionsQuery {
  readonly q?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface CreateContactInput {
  readonly name: string;
  readonly title?: string | null;
  readonly phone?: string | null;
  readonly email?: string | null;
  readonly isPrimary?: boolean;
}

export interface UpdateContactInput {
  readonly name?: string;
  readonly title?: string | null;
  readonly phone?: string | null;
  readonly email?: string | null;
  readonly isPrimary?: boolean;
}

export interface CreateAddressInput {
  readonly address: string;
  readonly isDefault?: boolean;
}

export interface UpdateAddressInput {
  readonly address?: string;
  readonly isDefault?: boolean;
  readonly status?: PartyStatus;
}

/** 建客户 / 供应商的共同入参：可带实体信息，或指定已有 entityId（两者二选一）。 */
export interface CreatePartyInput {
  readonly name?: string;
  readonly entityId?: string;
  readonly entityType?: 'company' | 'person';
  readonly taxId?: string | null;
  readonly address?: string | null;
  readonly phone?: string | null;
  readonly email?: string | null;
  readonly group?: string | null;
  readonly note?: string | null;
}

export interface CreateCustomerInput extends CreatePartyInput {
  readonly salespersonUserId?: string | null;
  /** RS-CUS-009：行末两项状态标记；不填就是未设置。 */
  readonly hiddenFromMall?: boolean | null;
  readonly isRecommended?: boolean | null;
  readonly legacyAccount?: string | null;
  readonly fileIds?: readonly string[];
}

export interface UpdateCustomerInput {
  readonly name?: string;
  readonly fileIds?: readonly string[];
  /** RS-CUS-009：只发要改的那一个键。 */
  readonly hiddenFromMall?: boolean | null;
  readonly isRecommended?: boolean | null;
  readonly legacyAccount?: string | null;
  readonly taxId?: string | null;
  readonly address?: string | null;
  readonly phone?: string | null;
  readonly email?: string | null;
  readonly group?: string | null;
  readonly salespersonUserId?: string | null;
  readonly note?: string | null;
}

export interface CreateSupplierInput extends CreatePartyInput {
  readonly buyerUserId?: string | null;
  readonly payeeAccountNo?: string | null;
  readonly payeeBankName?: string | null;
  readonly payeeBankCode?: string | null;
  // 复刻补齐（第三批，R-015）：形状由服务层判（非 {name,value} 数组 422）。
  readonly legalPerson?: string | null;
  readonly legacyAccount?: string | null;
  readonly hiddenFromMall?: boolean | null;
  readonly isRecommended?: boolean | null;
  readonly customFields?: unknown;
  readonly fileIds?: readonly string[];
}

export interface UpdateSupplierInput extends UpdateCustomerInput {
  readonly buyerUserId?: string | null;
  readonly payeeAccountNo?: string | null;
  readonly payeeBankName?: string | null;
  readonly payeeBankCode?: string | null;
  readonly status?: PartyStatus;
  readonly legalPerson?: string | null;
  readonly customFields?: unknown;
}

/** 路由传来的会话操作人，与业务写入同事务追加一行（同第一片）。 */
export interface PartyOperationContext {
  readonly actor: { readonly actorId: string; readonly actorName: string };
  readonly requestId: string;
}

interface EntityRow {
  readonly id: string;
  readonly name: string;
  readonly entityType: string;
  readonly unifiedCreditCode: string | null;
  readonly registeredAddress: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly createdAt: string | Date;
  readonly updatedAt: string | Date;
}

interface CustomerRow {
  readonly id: string;
  readonly entityId: string;
  readonly code: string;
  readonly hiddenFromMall: boolean | null;
  readonly isRecommended: boolean | null;
  readonly legacyAccount: string | null;
  readonly customerGroupCode: string | null;
  readonly salespersonUserId: string | null;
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
  readonly customFields: readonly { readonly name: string; readonly value: string }[] | null;
  readonly lastContactAt: string | Date | null;
  readonly nextContactDate: string | Date | null;
  readonly primaryContactId: string | null;
  readonly createdById: string | null;
  readonly createdAt: string | Date;
  readonly updatedAt: string | Date;
}

interface SupplierRow {
  readonly id: string;
  readonly entityId: string;
  readonly code: string;
  readonly supplierGroupCode: string | null;
  readonly buyerUserId: string | null;
  readonly payeeAccountNo: string | null;
  readonly payeeBankName: string | null;
  readonly payeeBankCode: string | null;
  readonly note: string | null;
  readonly status: PartyStatus;
  // 复刻补齐（第三批，R-015）：法人姓名与自定义字段，原样存取。
  readonly legalPerson: string | null;
  readonly legacyAccount: string | null;
  readonly hiddenFromMall: boolean | null;
  readonly isRecommended: boolean | null;
  readonly customFields: readonly { readonly name: string; readonly value: string }[] | null;
  readonly primaryContactId: string | null;
  readonly createdById: string | null;
  readonly createdAt: string | Date;
  readonly updatedAt: string | Date;
}

interface ContactRow {
  readonly id: string;
  readonly ownerType: 'customer' | 'supplier';
  readonly ownerId: string;
  readonly name: string;
  readonly title: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly isPrimary: boolean;
  readonly socialMediaType: string | null;
  readonly socialAccount: string | null;
  readonly department: string | null;
  readonly decisionRole: string | null;
  readonly createdAt: string | Date;
  readonly updatedAt: string | Date;
}

interface AddressRow {
  readonly id: string;
  readonly customerId: string;
  readonly address: string;
  readonly isDefault: boolean;
  readonly status: PartyStatus;
  readonly createdAt: string | Date;
  readonly updatedAt: string | Date;
}

/** 列表的原始行：档案 + 实体 + 主联系人（左连接出的一行）。 */
interface ListRow {
  readonly id: string;
  readonly code: string;
  readonly hidden_from_mall: boolean | null;
  readonly is_recommended: boolean | null;
  /** 供应商列表才 select 这一列；客户列表不读绑定账号。 */
  readonly legacy_account: string | null;
  readonly group_code: string | null;
  readonly person_user_id: string | null;
  readonly status: string | null;
  readonly note: string | null;
  readonly source_code: string | null;
  readonly level_code: string | null;
  readonly follow_up_status_code: string | null;
  readonly last_contact_at: string | Date | null;
  readonly created_at: string | Date;
  readonly updated_at: string | Date;
  readonly name: string;
  readonly phone: string | null;
  readonly email: string | null;
  readonly pc_name: string | null;
  readonly pc_phone: string | null;
  readonly pc_title: string | null;
}

const iso = (value: string | Date): string =>
  value instanceof Date ? value.toISOString() : String(value);

const text = (value: string | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function changesOf(
  before: Record<string, unknown>,
  values: Record<string, unknown>,
): { field: string; before?: unknown; after?: unknown }[] {
  return Object.entries(values).map(([field, after]) => ({
    field,
    ...(before[field] === undefined ? {} : { before: before[field] }),
    after,
  }));
}

async function namesOf(
  employees: EmployeeService,
  userIds: readonly (string | null)[],
): Promise<Map<string, string | null>> {
  const wanted = [...new Set(userIds.filter((id): id is string => id !== null && id !== ''))];
  if (wanted.length === 0) return new Map();
  // 只取在职员工选项：只回账号标识与姓名，邮箱、工号、部门根本不查。
  const options = await employees.activePersonOptions(wanted);
  return new Map(options.map((option) => [option.userId, option.name] as const));
}

async function logOperation(
  tx: DatabaseConnection,
  op: PartyOperationContext | undefined,
  docType: 'customers' | 'suppliers',
  input: Omit<OperationLogInput, 'requestId' | 'whitelist' | 'sensitiveFields' | 'docType'>,
  whitelist: readonly string[],
  sensitiveFields: readonly string[],
): Promise<void> {
  if (op === undefined) return;
  const knex = await tx.client<Knex>();
  await recordOperation(knex, op.actor, {
    ...input,
    docType,
    requestId: op.requestId,
    whitelist,
    sensitiveFields,
  });
}

/**
 * 自动挂接已有实体的规则：税号都有且相同，或都没有税号时名称完全相同。
 * 与迁移的 groupIntoEntities、第一片 DatabasePartnerMutations.findEntity 逐字一致。
 */
async function findEntity(
  tx: DatabaseConnection,
  name: string,
  taxId: string | null,
): Promise<EntityRow | undefined> {
  const entities = [...(await tx.repository<EntityRow>('businessEntities').findMany())];
  entities.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  if (taxId !== null) {
    return entities.find((entity) => entity.unifiedCreditCode === taxId);
  }
  return entities.find(
    (entity) => text(entity.unifiedCreditCode) === null && entity.name === name,
  );
}

async function assertDict(
  tx: DatabaseConnection,
  dictType: string,
  code: string,
): Promise<void> {
  try {
    await assertActiveCodes(tx, dictType, [code]);
  } catch (error) {
    if (error instanceof BizDictRuleError && error.code === 'code-inactive') {
      return fail('dict-code-invalid', code);
    }
    throw error;
  }
}

/** 复刻补齐第 1 条：档案上字典列的码 → bizDict 类型，写入前逐列校验在用值。 */
const CUSTOMER_REPLICA_DICTS: Readonly<Record<string, string>> = {
  tradeType: 'trade_type',
  sourceCode: 'customer_source',
  levelCode: 'customer_level',
  sizeCode: 'company_scale',
  followUpStatusCode: 'follow_up_status',
};
const CONTACT_REPLICA_DICTS: Readonly<Record<string, string>> = {
  socialMediaType: 'social_media_type',
  decisionRole: 'decision_role',
};

async function assertCustomerReplica(
  tx: DatabaseConnection,
  input: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const values: Record<string, unknown> = {};
  for (const [field, dictType] of Object.entries(CUSTOMER_REPLICA_DICTS)) {
    if (!hasOwn(input, field)) continue;
    const value = text(input[field] as string | null | undefined);
    if (value !== null) await assertDict(tx, dictType, value);
    values[field] = value;
  }
  for (const field of ['alias', 'website', 'legalPerson', 'legacyAccount'] as const) {
    if (hasOwn(input, field)) values[field] = text(input[field] as string | null | undefined);
  }
  if (hasOwn(input, 'tagCodes')) {
    const codes = input.tagCodes === null || input.tagCodes === undefined
      ? null
      : (input.tagCodes as readonly string[]);
    if (codes !== null && codes.length > 0) await assertActiveCodes(tx, 'customer_tag', [...codes]);
    values.tagCodes = codes === null ? null : [...codes];
  }
  if (hasOwn(input, 'customFields')) {
    const fields = input.customFields === null || input.customFields === undefined
      ? null
      : (input.customFields as readonly { readonly name: string; readonly value: string }[]);
    if (fields !== null && fields.length > 10) return fail('custom-fields-too-many', 'customFields');
    values.customFields = fields === null ? null : fields.map((row) => ({
      name: row.name,
      value: row.value,
    }));
  }
  return values;
}

/**
 * 复刻补齐（第三批，R-015）：供应商的法人姓名与自定义字段。
 * 客户侧的形状由 zod 收口；供应商这边设计约定「非 {name,value} 数组 422
 * SUPPLIER_CUSTOM_FIELD_INVALID」，所以线上形状放宽、这里逐项判：
 * null 清空，不是数组或元素缺名称/值（名称去空白后 1–64 字符、值 ≤255 字符）都 422。
 */
async function assertSupplierReplica(
  input: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const values: Record<string, unknown> = {};
  if (hasOwn(input, 'legalPerson')) {
    values.legalPerson = text(input.legalPerson as string | null | undefined);
  }
  // RS-PUR-012：外部账号标识原样存取的空串转 null，不对接百卓、不做校验或联动。
  if (hasOwn(input, 'legacyAccount')) {
    values.legacyAccount = text(input.legacyAccount as string | null | undefined);
  }
  if (hasOwn(input, 'customFields')) {
    const raw = input.customFields;
    if (raw === null || raw === undefined) {
      values.customFields = null;
    } else if (!Array.isArray(raw)) {
      return fail('custom-field-invalid', 'customFields');
    } else {
      const fields = raw as readonly unknown[];
      if (fields.length > 10) return fail('custom-fields-too-many', 'customFields');
      values.customFields = fields.map((entry) => {
        if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
          return fail('custom-field-invalid');
        }
        const record = entry as Record<string, unknown>;
        // 恰好 {name, value} 两组键：多带键的组不是设计约定的形状，也拒。
        if (
          Object.keys(record).length !== 2 ||
          !hasOwn(record, 'name') || !hasOwn(record, 'value')
        ) {
          return fail('custom-field-invalid');
        }
        const { name, value } = record;
        const nameText = typeof name === 'string' ? name.trim() : '';
        if (nameText === '' || nameText.length > 64 || typeof value !== 'string' || value.length > 255) {
          return fail('custom-field-invalid');
        }
        return { name: nameText, value };
      });
    }
  }
  return values;
}

async function assertContactReplica(
  tx: DatabaseConnection,
  input: Readonly<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const values: Record<string, unknown> = {};
  for (const [field, dictType] of Object.entries(CONTACT_REPLICA_DICTS)) {
    if (!hasOwn(input, field)) continue;
    const value = text(input[field] as string | null | undefined);
    if (value !== null) await assertDict(tx, dictType, value);
    values[field] = value;
  }
  if (hasOwn(input, 'socialAccount')) {
    values.socialAccount = text(input.socialAccount as string | null | undefined);
  }
  if (hasOwn(input, 'department')) {
    values.department = text(input.department as string | null | undefined);
  }
  return values;
}

async function assertPerson(employees: EmployeeService, userId: string): Promise<void> {
  if (!(await employees.isActive(userId))) {
    return fail('person-invalid', userId);
  }
}

async function hasArchive(
  connection: DatabaseConnection,
  archive: 'customers' | 'suppliers',
  entityId: string,
): Promise<boolean> {
  const row = await connection
    .repository<{ id: string; entityId: string }>(archive)
    .findOne({ filter: { entityId } });
  return row !== undefined && row !== null;
}

/**
 * R-096 的数据模型：既是客户又是供应商的实体，两张档案表共用同一个 id。
 * 没有档案时返回 null，调用方才发新 id；另一侧已有档案时必须沿用它的 id，
 * 这样十几张业务表的 customerId / supplierId 不需要回填。
 */
async function archiveIdForEntity(
  connection: DatabaseConnection,
  archive: 'customers' | 'suppliers',
  entityId: string,
): Promise<string | null> {
  const row = await connection
    .repository<{ id: string; entityId: string }>(archive)
    .findOne({ filter: { entityId } });
  return row === undefined || row === null ? null : row.id;
}

function contactRecord(row: ContactRow): PartyContactRecord {
  return {
    id: row.id,
    name: row.name,
    title: row.title ?? null,
    phone: row.phone ?? null,
    email: row.email ?? null,
    isPrimary: Boolean(row.isPrimary),
    socialMediaType: row.socialMediaType ?? null,
    socialAccount: row.socialAccount ?? null,
    department: row.department ?? null,
    decisionRole: row.decisionRole ?? null,
  };
}

function addressRecord(row: AddressRow): PartyAddressRecord {
  return {
    id: row.id,
    address: row.address,
    isDefault: Boolean(row.isDefault),
    status: row.status,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

function entityRecord(row: EntityRow): PartyEntityRecord {
  return {
    id: row.id,
    name: row.name,
    entityType: row.entityType,
    unifiedCreditCode: row.unifiedCreditCode ?? null,
    registeredAddress: row.registeredAddress ?? null,
    phone: row.phone ?? null,
    email: row.email ?? null,
  };
}

function primaryContactOf(row: ListRow): PartyPrimaryContact | null {
  if (row.pc_name === null || row.pc_name === undefined) return null;
  return { name: row.pc_name, phone: row.pc_phone ?? null, title: row.pc_title ?? null };
}

/** 两个列表共用的「多词同时满足」条件：每个词都要命中名称或编码。 */
function termFilters(
  builder: Knex.QueryBuilder,
  aliases: { readonly name: string; readonly code: string },
  q: string | undefined,
): void {
  if (q === undefined) return;
  for (const term of q.trim().split(/\s+/u).filter((part) => part !== '')) {
    void builder.where((inner) => {
      inner
        .whereILike(`${aliases.name}.name`, `%${term}%`)
        .orWhereILike(`${aliases.code}.code`, `%${term}%`);
    });
  }
}

async function countOf(base: Knex.QueryBuilder): Promise<number> {
  const row = await base
    .clone()
    .clear('select')
    .count('* as count')
    .first<{ count?: string | number }>();
  return Number(row?.count ?? 0);
}

function pageOf(query: { page: number; pageSize: number }): { start: number; take: number } {
  return { start: (query.page - 1) * query.pageSize, take: query.pageSize };
}

/**
 * 日期筛选的日界按 Asia/Shanghai 自然日算（与「今日 / 本月」一致）：
 * 起取当天 00:00+08:00，止取次日 00:00+08:00 前 1 毫秒，两者都换成 UTC 串。
 */
const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/u;
const dayStart = (value: string): string =>
  DAY_ONLY.test(value) ? new Date(`${value}T00:00:00+08:00`).toISOString() : value;
const dayEnd = (value: string): string =>
  DAY_ONLY.test(value)
    ? new Date(new Date(`${value}T00:00:00+08:00`).getTime() + 86_400_000 - 1).toISOString()
    : value;

interface DictNameRow {
  readonly dict_type: string;
  readonly code: string;
  readonly name: string;
}

/**
 * 列表行上的字典码 → 名称。码在字典里查不到（历史值）时由调用方回码，不丢行。
 * 只按需要的类型与码取，不把整张字典读进内存。
 */
async function dictNamesOf(
  knex: Knex,
  wanted: readonly { readonly type: string; readonly code: string | null }[],
): Promise<Map<string, string>> {
  const pairs = wanted.filter(
    (pair): pair is { readonly type: string; readonly code: string } => pair.code !== null,
  );
  if (pairs.length === 0) return new Map();
  const rows = (await knex('biz_dict_entries')
    .select('dict_type', 'code', 'name')
    .whereIn('dict_type', [...new Set(pairs.map((pair) => pair.type))])
    .whereIn('code', [...new Set(pairs.map((pair) => pair.code))])) as DictNameRow[];
  return new Map(rows.map((row) => [`${row.dict_type}\u0000${row.code}`, row.name]));
}

interface RelatedCountRow {
  readonly customer_id?: string;
  readonly supplier_id?: string;
  readonly count?: string | number;
}

async function relatedCounts(
  knex: Knex,
  table: 'sales_orders' | 'purchase_orders',
  column: 'customer_id' | 'supplier_id',
  ids: readonly string[],
): Promise<Map<string, number>> {
  const wanted = [...new Set(ids.filter((id) => id !== ''))];
  if (wanted.length === 0) return new Map();
  const rows = (await knex<RelatedCountRow, RelatedCountRow[]>(table)
    .select(column)
    .count('* as count')
    .whereIn(column, wanted)
    .groupBy(column)) as unknown as RelatedCountRow[];
  return new Map(
    rows.map((row) => [
      String(column === 'customer_id' ? row.customer_id : row.supplier_id),
      Number(row.count ?? 0),
    ] as const),
  );
}

class CustomerService {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly codes: CodeService,
    private readonly employees: EmployeeService,
    private readonly docFiles: DocFiles,
  ) {}

  private async knex(): Promise<Knex> {
    return await this.database.connection().client<Knex>();
  }

  private listBase(knex: Knex, query: CustomerListQuery): Knex.QueryBuilder {
    const base = knex('customers as c')
      .join('business_entities as e', 'e.id', 'c.entity_id')
      .leftJoin('contacts as pc', 'pc.id', 'c.primary_contact_id')
      .select(
        'c.id as id',
        'c.code as code',
        'c.hidden_from_mall as hidden_from_mall',
        'c.is_recommended as is_recommended',
        'c.customer_group_code as group_code',
        'c.salesperson_user_id as person_user_id',
        'c.note as note',
        'c.source_code as source_code',
        'c.level_code as level_code',
        'c.follow_up_status_code as follow_up_status_code',
        'c.last_contact_at as last_contact_at',
        'c.created_at as created_at',
        'c.updated_at as updated_at',
        'e.name as name',
        'e.phone as phone',
        'e.email as email',
        'pc.name as pc_name',
        'pc.phone as pc_phone',
        'pc.title as pc_title',
      );
    if (query.group !== undefined) void base.where('c.customer_group_code', query.group);
    if (query.salesperson !== undefined) {
      void base.where('c.salesperson_user_id', query.salesperson);
    }
    if (query.sourceCode !== undefined) void base.where('c.source_code', query.sourceCode);
    if (query.levelCode !== undefined) void base.where('c.level_code', query.levelCode);
    if (query.followUpStatusCode !== undefined) {
      void base.where('c.follow_up_status_code', query.followUpStatusCode);
    }
    if (query.contactFrom !== undefined) {
      void base.where('c.last_contact_at', '>=', dayStart(query.contactFrom));
    }
    if (query.contactTo !== undefined) {
      void base.where('c.last_contact_at', '<=', dayEnd(query.contactTo));
    }
    if (query.nextContactFrom !== undefined) {
      void base.where('c.next_contact_date', '>=', dayStart(query.nextContactFrom));
    }
    if (query.nextContactTo !== undefined) {
      void base.where('c.next_contact_date', '<=', dayEnd(query.nextContactTo));
    }
    termFilters(base, { name: 'e', code: 'c' }, query.q);
    return base;
  }

  /** 路由传进来的授权视图：由它决定是否查询销售订单数，仓储自己不猜权限。 */
  public async list(
    query: CustomerListQuery,
    auth: { readonly canViewOrders: () => Promise<boolean> },
  ): Promise<{
    readonly items: readonly CustomerListRow[];
    readonly total: number;
  }> {
    const knex = await this.knex();
    const base = this.listBase(knex, query);
    const total = await countOf(base);
    const { start, take } = pageOf(query);
    const rows = (await base
      .clone()
      .orderBy('c.code', 'asc')
      .limit(take)
      .offset(start)) as ListRow[];
    const names = await namesOf(
      this.employees,
      rows.map((row) => row.person_user_id),
    );
    // 没有 salesOrders.view 时既不查销售订单，也不把这一列写进回包。
    const counts = (await auth.canViewOrders())
      ? await relatedCounts(
          knex,
          'sales_orders',
          'customer_id',
          rows.map((row) => row.id),
        )
      : undefined;
    const dictNames = await dictNamesOf(knex, [
      ...rows.map((row) => ({ type: 'customer_source', code: row.source_code })),
      ...rows.map((row) => ({ type: 'customer_level', code: row.level_code })),
      ...rows.map((row) => ({ type: 'follow_up_status', code: row.follow_up_status_code })),
    ]);
    const dictName = (type: string, code: string | null): string | null =>
      code === null ? null : dictNames.get(`${type}\u0000${code}`) ?? code;
    return {
      items: rows.map((row) => ({
        id: row.id,
        code: row.code,
        name: row.name,
        phone: row.phone ?? null,
        email: row.email ?? null,
        group: row.group_code ?? null,
        salesperson: row.person_user_id === null
          ? null
          : { userId: row.person_user_id, name: names.get(row.person_user_id) ?? null },
        primaryContact: primaryContactOf(row),
        source: dictName('customer_source', row.source_code ?? null),
        level: dictName('customer_level', row.level_code ?? null),
        followUpStatus: dictName('follow_up_status', row.follow_up_status_code ?? null),
        lastContactAt: row.last_contact_at === null || row.last_contact_at === undefined
          ? null
          : iso(row.last_contact_at),
        hiddenFromMall: row.hidden_from_mall ?? null,
        isRecommended: row.is_recommended ?? null,
        ...(counts === undefined ? {} : { relatedOrderCount: counts.get(row.id) ?? 0 }),
        createdAt: iso(row.created_at),
        updatedAt: iso(row.updated_at),
      })),
      total,
    };
  }

  /**
   * R-028 售后加片：只读联系方式的窄列表。
   * 只查 id/code/name 与联系人、地址两类小表；非 q 的档案筛选一律不按它过滤，
   * 既避免把被裁字段变成可探测的条件，也与界面（窄模式不画筛选）一致。
   */
  public async listContacts(query: CustomerListQuery): Promise<{
    readonly items: readonly CustomerNarrowRow[];
    readonly total: number;
  }> {
    const knex = await this.knex();
    const base = knex('customers as c')
      .join('business_entities as e', 'e.id', 'c.entity_id')
      .select('c.id as id', 'c.code as code', 'e.name as name');
    termFilters(base, { name: 'e', code: 'c' }, query.q);
    const total = await countOf(base);
    const { start, take } = pageOf(query);
    const rows = (await base
      .clone()
      .orderBy('c.code', 'asc')
      .limit(take)
      .offset(start)) as readonly { readonly id: string; readonly code: string; readonly name: string }[];
    const ids = rows.map((row) => row.id);
    const emptyContacts = new Map<string, CustomerNarrowContact[]>();
    const emptyAddresses = new Map<string, CustomerNarrowAddress[]>();
    const [contacts, addresses] = ids.length === 0
      ? [emptyContacts, emptyAddresses] as const
      : await Promise.all([
          this.narrowContactsOf(knex, ids),
          this.narrowAddressesOf(knex, ids),
        ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        code: row.code,
        name: row.name,
        contacts: contacts.get(row.id) ?? [],
        addresses: addresses.get(row.id) ?? [],
      })),
      total,
    };
  }

  /** R-028 售后加片：只读联系方式的窄详情；客户不存在返回 undefined。 */
  public async detailContacts(id: string): Promise<CustomerNarrowRow | undefined> {
    const knex = await this.knex();
    const row = (await knex('customers as c')
      .join('business_entities as e', 'e.id', 'c.entity_id')
      .where('c.id', '=', id)
      .select('c.id as id', 'c.code as code', 'e.name as name')
      .first()) as { readonly id: string; readonly code: string; readonly name: string } | undefined;
    if (row === undefined) return undefined;
    const [contacts, addresses] = await Promise.all([
      this.narrowContactsOf(knex, [row.id]),
      this.narrowAddressesOf(knex, [row.id]),
    ]);
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      contacts: contacts.get(row.id) ?? [],
      addresses: addresses.get(row.id) ?? [],
    };
  }

  private async narrowContactsOf(
    knex: Knex,
    ids: readonly string[],
  ): Promise<Map<string, CustomerNarrowContact[]>> {
    const rows = (await knex('contacts')
      .where('owner_type', '=', 'customer')
      .whereIn('owner_id', ids)
      .select(
        'owner_id as owner_id',
        'id as id',
        'name as name',
        'title as title',
        'phone as phone',
        'email as email',
        'is_primary as is_primary',
      )
      .orderBy('owner_id', 'asc')
      .orderBy('is_primary', 'desc')
      .orderBy('id', 'asc')) as readonly {
        readonly owner_id: string;
        readonly name: string;
        readonly title: string | null;
        readonly phone: string | null;
        readonly email: string | null;
      }[];
    const grouped = new Map<string, CustomerNarrowContact[]>();
    for (const row of rows) {
      const list = grouped.get(row.owner_id) ?? [];
      list.push({
        name: row.name,
        title: row.title ?? null,
        phone: row.phone ?? null,
        email: row.email ?? null,
      });
      grouped.set(row.owner_id, list);
    }
    return grouped;
  }

  private async narrowAddressesOf(
    knex: Knex,
    ids: readonly string[],
  ): Promise<Map<string, CustomerNarrowAddress[]>> {
    const rows = (await knex('customer_addresses')
      .whereIn('customer_id', ids)
      .select(
        'customer_id as customer_id',
        'id as id',
        'address as address',
        'is_default as is_default',
      )
      .orderBy('customer_id', 'asc')
      .orderBy('is_default', 'desc')
      .orderBy('id', 'asc')) as readonly {
        readonly customer_id: string;
        readonly address: string;
      }[];
    const grouped = new Map<string, CustomerNarrowAddress[]>();
    for (const row of rows) {
      const list = grouped.get(row.customer_id) ?? [];
      list.push({ address: row.address });
      grouped.set(row.customer_id, list);
    }
    return grouped;
  }

  public async options(query: PartyOptionsQuery): Promise<{
    readonly items: readonly PartyOption[];
    readonly total: number;
  }> {
    const knex = await this.knex();
    const base = knex('customers as c')
      .join('business_entities as e', 'e.id', 'c.entity_id')
      .select('c.id as id', 'c.code as code', 'e.name as name');
    termFilters(base, { name: 'e', code: 'c' }, query.q);
    const total = await countOf(base);
    const { start, take } = pageOf(query);
    const rows = (await base.clone().orderBy('c.code', 'asc').limit(take).offset(start)) as {
      readonly id: string;
      readonly code: string;
      readonly name: string;
    }[];
    return { items: rows.map((row) => ({ id: row.id, code: row.code, name: row.name })), total };
  }

  private async load(
    connection: DatabaseConnection,
    id: string,
  ): Promise<{ readonly customer: CustomerRow; readonly entity: EntityRow } | undefined> {
    const customer = await connection
      .repository<CustomerRow>('customers')
      .findOne({ filter: { id } });
    if (customer === undefined || customer === null) return undefined;
    const entity = await connection
      .repository<EntityRow>('businessEntities')
      .findOne({ filter: { id: customer.entityId } });
    if (entity === undefined || entity === null) return undefined;
    return { customer, entity };
  }

  private async contactsOf(
    connection: DatabaseConnection,
    id: string,
  ): Promise<readonly ContactRow[]> {
    const rows = await connection
      .repository<ContactRow>('contacts')
      .findMany({ filter: { ownerId: id } });
    return rows
      .filter((row) => row.ownerType === 'customer')
      .sort((left, right) => {
        if (left.isPrimary !== right.isPrimary) return left.isPrimary ? -1 : 1;
        return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
      });
  }

  private async addressesOf(
    connection: DatabaseConnection,
    customerId: string,
  ): Promise<readonly AddressRow[]> {
    const rows = await connection
      .repository<AddressRow>('customerAddresses')
      .findMany({ filter: { customerId } });
    return [...rows].sort((left, right) => {
      if (left.isDefault !== right.isDefault) return left.isDefault ? -1 : 1;
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    });
  }

  /** 与档案保存同一事务整组绑定；文件非法按 R-008 的规则码收口成 422。 */
  private async bindFiles(
    connection: DatabaseConnection,
    id: string,
    fileIds: readonly string[] | undefined,
    uploaderId: string,
  ): Promise<void> {
    if (fileIds === undefined) return;
    try {
      await this.docFiles.bind(
        await connection.client<Knex>(), 'customer', id, fileIds, uploaderId,
      );
    } catch (error) {
      if (error instanceof DocFileRuleError) return fail('file-invalid', error.code);
      throw error;
    }
  }

  private async render(
    connection: DatabaseConnection,
    id: string,
  ): Promise<CustomerDetailView> {
    const row = await this.load(connection, id);
    if (row === undefined) return fail('not-found');
    const knex = await connection.client<Knex>();
    const [contacts, addresses, names, alsoSupplier, files] = await Promise.all([
      this.contactsOf(connection, id),
      this.addressesOf(connection, id),
      namesOf(this.employees, [row.customer.salespersonUserId]),
      hasArchive(connection, 'suppliers', row.entity.id),
      this.docFiles.filesOf(knex, 'customer', id),
    ]);
    // RS-CUS-022：新建人按 createdById 读姓名；只取 user 表的 id / name 两列。
    const creator = row.customer.createdById === null ||
      row.customer.createdById === undefined
      ? undefined
      : await knex<{ id: string; name: string | null }>('user')
        .select('id', 'name')
        .where('id', row.customer.createdById)
        .first();
    return {
      id: row.customer.id,
      code: row.customer.code,
      name: row.entity.name,
      entity: entityRecord(row.entity),
      group: row.customer.customerGroupCode ?? null,
      salesperson: row.customer.salespersonUserId === null
        ? null
        : {
            userId: row.customer.salespersonUserId,
            name: names.get(row.customer.salespersonUserId) ?? null,
          },
      note: row.customer.note ?? null,
      tradeType: row.customer.tradeType ?? null,
      alias: row.customer.alias ?? null,
      website: row.customer.website ?? null,
      sourceCode: row.customer.sourceCode ?? null,
      levelCode: row.customer.levelCode ?? null,
      sizeCode: row.customer.sizeCode ?? null,
      tagCodes: row.customer.tagCodes ?? null,
      legalPerson: row.customer.legalPerson ?? null,
      followUpStatusCode: row.customer.followUpStatusCode ?? null,
      customFields: row.customer.customFields ?? null,
      lastContactAt: row.customer.lastContactAt === null || row.customer.lastContactAt === undefined
        ? null
        : iso(row.customer.lastContactAt),
      nextContactDate: row.customer.nextContactDate === null ||
        row.customer.nextContactDate === undefined
        ? null
        : iso(row.customer.nextContactDate),
      files,
      contacts: contacts.map(contactRecord),
      addresses: addresses.map(addressRecord),
      createdBy: creator === undefined
        ? null
        : { userId: creator.id, name: creator.name ?? creator.id },
      hiddenFromMall: row.customer.hiddenFromMall ?? null,
      isRecommended: row.customer.isRecommended ?? null,
      legacyAccount: row.customer.legacyAccount ?? null,
      createdAt: iso(row.customer.createdAt),
      updatedAt: iso(row.customer.updatedAt),
      alsoSupplier,
    };
  }

  public async detail(id: string): Promise<CustomerDetailView | undefined> {
    try {
      return await this.render(this.database.connection(), id);
    } catch (error) {
      if (error instanceof PartyRuleError && error.code === 'not-found') return undefined;
      throw error;
    }
  }

  public async create(
    input: CreateCustomerInput,
    actorId?: string,
    op?: PartyOperationContext,
  ): Promise<CustomerDetailView> {
    return await this.database.transaction(async (tx) => {
      const now = new Date();
      const group = text(input.group);
      const salesperson = text(input.salespersonUserId);
      if (group !== null) await assertDict(tx, 'customer_group', group);
      if (salesperson !== null) await assertPerson(this.employees, salesperson);
      const replica = await assertCustomerReplica(
        tx,
        input as unknown as Record<string, unknown>,
      );

      let entityId: string;
      let resolvedName: string;
      let linkedExistingEntity = false;
      if (input.entityId !== undefined) {
        const given = (['name', 'taxId', 'address', 'phone', 'email', 'entityType'] as const)
          .filter((key) => (input as unknown as Record<string, unknown>)[key] !== null &&
            (input as unknown as Record<string, unknown>)[key] !== undefined);
        if (given.length > 0) return fail('entity-args-conflict', given.join(','));
        const entity = await tx
          .repository<EntityRow>('businessEntities')
          .findOne({ filter: { id: input.entityId } });
        if (entity === undefined || entity === null) return fail('entity-not-found', input.entityId);
        entityId = entity.id;
        resolvedName = entity.name;
        linkedExistingEntity = true;
      } else {
        const name = text(input.name);
        if (name === null) return fail('invalid-name');
        const taxId = text(input.taxId);
        const existing = await findEntity(tx, name, taxId);
        if (existing !== undefined) {
          entityId = existing.id;
          resolvedName = existing.name;
          linkedExistingEntity = true;
        } else {
          resolvedName = name;
          entityId = randomUUID();
          try {
            await tx.repository<EntityRow>('businessEntities').createOne({
              values: {
                id: entityId,
                name,
                entityType: input.entityType ?? 'company',
                unifiedCreditCode: taxId,
                registeredAddress: input.address ?? null,
                phone: input.phone ?? null,
                email: input.email ?? null,
                createdAt: now,
                updatedAt: now,
              },
            });
          } catch (error) {
            // 并发两次同名同税号建单：后到的那次撞唯一约束，回 409（与同实体同侧重复建同一个码），不许 500。
            if (isUniqueConstraintViolation(error)) return fail('entity-conflict', taxId ?? name);
            throw error;
          }
        }
      }

      if (await hasArchive(tx, 'customers', entityId)) {
        return fail('entity-conflict', entityId);
      }
      // 同一实体的供应商档案已经存在时沿用它的 id（两张表主键互不冲突）。
      const id = await archiveIdForEntity(tx, 'suppliers', entityId) ?? randomUUID();
      const code = await this.codes.nextCode(tx, CODE_PREFIXES.customer);
      try {
        await tx.repository<CustomerRow>('customers').createOne({
          values: {
            id,
            entityId,
            code,
            customerGroupCode: group,
            salespersonUserId: salesperson,
            note: input.note ?? null,
            ...replica,
            // RS-CUS-009：不填就是未设置；空值不回填成 false。
            hiddenFromMall: input.hiddenFromMall ?? null,
            isRecommended: input.isRecommended ?? null,
            // 客户没有状态列：旧适配层的停用行为随第五片下线，这里不再写 status。
            primaryContactId: null,
            createdById: actorId ?? null,
            createdAt: now,
            updatedAt: now,
          },
        });
      } catch (error) {
        // entityId 唯一约束是并发下的最后一道门：先读后写漏掉的第二个请求在这里收口，
        // 撞主键或撞唯一约束都按既有规则码 409，不把数据库错误原样抛成 500。
        if (isUniqueConstraintViolation(error)) return fail('entity-conflict', entityId);
        throw error;
      }
      await this.bindFiles(
        tx, id, input.fileIds, actorId ?? op?.actor.actorId ?? '',
      );
      await logOperation(
        tx,
        op,
        'customers',
        {
          docId: id,
          docNo: code,
          action: 'create',
          changeSummary: {
            changed: [
              { field: 'name', after: resolvedName },
              ...(['group', 'salespersonUserId', 'note', 'taxId', 'phone', 'email', 'address',
                'tradeType', 'alias', 'website', 'sourceCode', 'levelCode', 'sizeCode',
                'tagCodes', 'legalPerson', 'followUpStatusCode', 'customFields'] as const)
                .filter((field) => (input as unknown as Record<string, unknown>)[field] !== undefined)
                .map((field) => ({
                  field,
                  after: (input as unknown as Record<string, unknown>)[field] ?? null,
                })),
            ],
          },
        },
        CUSTOMER_WHITELIST,
        CUSTOMER_SENSITIVE,
      );
      const detail = await this.render(tx, id);
      const alsoSupplier = await hasArchive(tx, 'suppliers', entityId);
      return {
        ...detail,
        linkedExistingEntity,
        linkedEntityIsSupplier: alsoSupplier,
      };
    });
  }

  public async update(
    id: string,
    input: UpdateCustomerInput,
    op?: PartyOperationContext,
  ): Promise<CustomerDetailView> {
    return await this.database.transaction(async (tx) => {
      const row = await this.load(tx, id);
      if (row === undefined) return fail('not-found');
      const raw = input as unknown as Record<string, unknown>;
      if (Object.keys(raw).length === 0) return fail('invalid-update');
      const group = hasOwn(raw, 'group') ? text(input.group) : undefined;
      if (group !== undefined && group !== null) {
        await assertDict(tx, 'customer_group', group);
      }
      const salesperson = hasOwn(raw, 'salespersonUserId')
        ? text(input.salespersonUserId)
        : undefined;
      if (salesperson !== undefined && salesperson !== null) {
        await assertPerson(this.employees, salesperson);
      }
      const replica = await assertCustomerReplica(
        tx,
        input as unknown as Record<string, unknown>,
      );
      const now = new Date();
      const before: Record<string, unknown> = {
        name: row.entity.name,
        taxId: row.entity.unifiedCreditCode,
        address: row.entity.registeredAddress,
        phone: row.entity.phone,
        email: row.entity.email,
        group: row.customer.customerGroupCode,
        salespersonUserId: row.customer.salespersonUserId,
        note: row.customer.note,
        hiddenFromMall: row.customer.hiddenFromMall,
        isRecommended: row.customer.isRecommended,
      };
      const entityValues: Record<string, unknown> = {};
      const valuesForLog: Record<string, unknown> = {};
      if (hasOwn(raw, 'name')) {
        const name = text(input.name);
        if (name === null) return fail('invalid-name');
        entityValues.name = name;
        valuesForLog.name = name;
      }
      for (const [key, column] of [
        ['taxId', 'unifiedCreditCode'],
        ['address', 'registeredAddress'],
        ['phone', 'phone'],
        ['email', 'email'],
      ] as const) {
        if (hasOwn(raw, key)) {
          entityValues[column] = raw[key];
          valuesForLog[key] = raw[key];
        }
      }
      const archiveValues: Record<string, unknown> = {};
      if (group !== undefined) {
        archiveValues.customerGroupCode = group;
        valuesForLog.group = group;
      }
      if (salesperson !== undefined) {
        archiveValues.salespersonUserId = salesperson;
        valuesForLog.salespersonUserId = salesperson;
      }
      if (hasOwn(raw, 'note')) {
        archiveValues.note = raw.note;
        valuesForLog.note = raw.note;
      }
      // RS-CUS-009：只接受布尔或 null；只改发来的那一个键，不连带改另一个。
      for (const key of ['hiddenFromMall', 'isRecommended'] as const) {
        const value = raw[key];
        if (value !== undefined && typeof value !== 'boolean' && value !== null)
          return fail('invalid-update');
        if (hasOwn(raw, key)) {
          archiveValues[key] = value ?? null;
          valuesForLog[key] = value ?? null;
        }
      }
      for (const [field, value] of Object.entries(replica)) {
        archiveValues[field] = value;
        valuesForLog[field] = value;
      }
      if (Object.keys(entityValues).length > 0) {
        try {
          await tx.repository<EntityRow>('businessEntities').updateOne({
            filter: { id: row.entity.id },
            values: { ...entityValues, updatedAt: now },
          });
        } catch (error) {
          if (isUniqueConstraintViolation(error)) return fail('entity-conflict');
          throw error;
        }
      }
      if (Object.keys(archiveValues).length > 0) {
        await tx.repository<CustomerRow>('customers').updateOne({
          filter: { id },
          values: { ...archiveValues, updatedAt: now },
        });
      }
      await this.bindFiles(tx, id, input.fileIds, op?.actor.actorId ?? '');
      await logOperation(
        tx,
        op,
        'customers',
        {
          docId: id,
          docNo: row.customer.code,
          action: 'update',
          changeSummary: { changed: changesOf(before, valuesForLog) },
        },
        CUSTOMER_WHITELIST,
        CUSTOMER_SENSITIVE,
      );
      const detail = await this.render(tx, id);
      return { ...detail, sharedWithSupplier: await hasArchive(tx, 'suppliers', row.entity.id) };
    });
  }

  /** 主联系人至多一条：设新主之前清掉同档案的旧主，并让档案指向它。 */
  private async setPrimary(
    tx: DatabaseConnection,
    id: string,
    contactId: string | null,
    now: Date,
  ): Promise<void> {
    const rows = await tx
      .repository<ContactRow>('contacts')
      .findMany({ filter: { ownerId: id, isPrimary: true } });
    for (const row of rows) {
      if (row.ownerType !== 'customer' || row.id === contactId) continue;
      await tx.repository<ContactRow>('contacts').updateOne({
        filter: { id: row.id },
        values: { isPrimary: false, updatedAt: now },
      });
    }
    if (contactId !== null) {
      await tx.repository<ContactRow>('contacts').updateOne({
        filter: { id: contactId },
        values: { isPrimary: true, updatedAt: now },
      });
    }
    await tx.repository<CustomerRow>('customers').updateOne({
      filter: { id },
      values: { primaryContactId: contactId, updatedAt: now },
    });
  }

  public async createContact(
    customerId: string,
    input: CreateContactInput,
    op?: PartyOperationContext,
  ): Promise<PartyContactRecord> {
    return await this.database.transaction(async (tx) => {
      const row = await this.load(tx, customerId);
      if (row === undefined) return fail('not-found');
      const now = new Date();
      const replica = await assertContactReplica(
        tx,
        input as unknown as Record<string, unknown>,
      );
      const id = randomUUID();
      await tx.repository<ContactRow>('contacts').createOne({
        values: {
          id,
          ownerType: 'customer',
          ownerId: customerId,
          name: input.name.trim(),
          title: input.title ?? null,
          phone: input.phone ?? null,
          email: input.email ?? null,
          isPrimary: false,
          socialMediaType: null,
          socialAccount: null,
          department: null,
          decisionRole: null,
          ...replica,
          createdAt: now,
          updatedAt: now,
        },
      });
      if (input.isPrimary === true) {
        await this.setPrimary(tx, customerId, id, now);
      }
      await logOperation(
        tx,
        op,
        'customers',
        {
          docId: customerId,
          docNo: row.customer.code,
          action: 'add_contact',
          changeSummary: {
            changed: [
              { field: 'name', after: input.name.trim() },
              { field: 'title', after: input.title ?? null },
              { field: 'phone', after: input.phone ?? null },
              { field: 'email', after: input.email ?? null },
              { field: 'isPrimary', after: input.isPrimary ?? false },
              ...Object.entries(replica).map(([field, after]) => ({ field, after })),
            ],
          },
        },
        CONTACT_WHITELIST,
        CONTACT_SENSITIVE,
      );
      return contactRecord((await tx.repository<ContactRow>('contacts').findOne({
        filter: { id },
      }))!);
    });
  }

  private async contactOf(
    connection: DatabaseConnection,
    customerId: string,
    contactId: string,
  ): Promise<ContactRow | undefined> {
    const row = await connection
      .repository<ContactRow>('contacts')
      .findOne({ filter: { id: contactId } });
    if (row === undefined || row === null) return undefined;
    if (row.ownerType !== 'customer' || row.ownerId !== customerId) return undefined;
    return row;
  }

  public async updateContact(
    customerId: string,
    contactId: string,
    input: UpdateContactInput,
    op?: PartyOperationContext,
  ): Promise<PartyContactRecord> {
    return await this.database.transaction(async (tx) => {
      const row = await this.load(tx, customerId);
      if (row === undefined) return fail('not-found');
      const contact = await this.contactOf(tx, customerId, contactId);
      if (contact === undefined) return fail('contact-not-found', contactId);
      const values: Record<string, unknown> = {};
      for (const key of ['name', 'title', 'phone', 'email', 'isPrimary'] as const) {
        if (hasOwn(input, key)) {
          values[key] = (input as unknown as Record<string, unknown>)[key];
        }
      }
      Object.assign(values, await assertContactReplica(
        tx,
        input as unknown as Record<string, unknown>,
      ));
      if (Object.keys(values).length === 0) return fail('invalid-update');
      const now = new Date();
      const before = {
        name: contact.name,
        title: contact.title,
        phone: contact.phone,
        email: contact.email,
        isPrimary: contact.isPrimary,
      };
      if (hasOwn(values, 'isPrimary') && values.isPrimary === false && contact.isPrimary) {
        await tx.repository<CustomerRow>('customers').updateOne({
          filter: { id: customerId },
          values: { primaryContactId: null, updatedAt: now },
        });
      }
      const { record } = await tx.repository<ContactRow>('contacts').updateOne({
        filter: { id: contactId },
        values: { ...values, updatedAt: now },
      });
      if (values.isPrimary === true) {
        await this.setPrimary(tx, customerId, contactId, now);
      }
      await logOperation(
        tx,
        op,
        'customers',
        {
          docId: customerId,
          docNo: row.customer.code,
          action: 'update_contact',
          changeSummary: { changed: changesOf(before, values) },
        },
        CONTACT_WHITELIST,
        CONTACT_SENSITIVE,
      );
      return contactRecord(record);
    });
  }

  /**
   * P0：删除联系人。与端点同一口径按 ownerId 限定，别的档案的 id 回 contact-not-found；
   * 删主联系人时把同档案其余行的 isPrimary 一并置假，并清档案的 primaryContactId。
   * 操作记录只在字段白名单里记值，姓名 / 电话 / 邮箱 / 社媒账号只记「改过」。
   */
  public async deleteContact(
    customerId: string,
    contactId: string,
    op?: PartyOperationContext,
  ): Promise<void> {
    return await this.database.transaction(async (tx) => {
      const row = await this.load(tx, customerId);
      if (row === undefined) return fail('not-found');
      const contact = await this.contactOf(tx, customerId, contactId);
      if (contact === undefined) return fail('contact-not-found', contactId);
      const now = new Date();
      if (contact.isPrimary || row.customer.primaryContactId === contactId) {
        const primaryRows = await tx
          .repository<ContactRow>('contacts')
          .findMany({ filter: { ownerId: customerId, isPrimary: true } });
        for (const entry of primaryRows) {
          if (entry.ownerType !== 'customer') continue;
          await tx.repository<ContactRow>('contacts').updateOne({
            filter: { id: entry.id },
            values: { isPrimary: false, updatedAt: now },
          });
        }
        await tx.repository<CustomerRow>('customers').updateOne({
          filter: { id: customerId },
          values: { primaryContactId: null, updatedAt: now },
        });
      }
      await tx.repository<ContactRow>('contacts').deleteOne({ filter: { id: contactId } });
      await logOperation(
        tx,
        op,
        'customers',
        {
          docId: customerId,
          docNo: row.customer.code,
          action: 'remove_contact',
          changeSummary: {
            changed: [
              { field: 'name', before: contact.name },
              { field: 'title', before: contact.title },
              { field: 'phone', before: contact.phone },
              { field: 'email', before: contact.email },
              { field: 'isPrimary', before: contact.isPrimary },
              { field: 'socialMediaType', before: contact.socialMediaType },
              { field: 'socialAccount', before: contact.socialAccount },
              { field: 'department', before: contact.department },
              { field: 'decisionRole', before: contact.decisionRole },
            ],
          },
        },
        CONTACT_WHITELIST,
        CONTACT_SENSITIVE,
      );
    });
  }

  public async createAddress(
    customerId: string,
    input: CreateAddressInput,
    op?: PartyOperationContext,
  ): Promise<PartyAddressRecord> {
    return await this.database.transaction(async (tx) => {
      const row = await this.load(tx, customerId);
      if (row === undefined) return fail('not-found');
      const now = new Date();
      const id = randomUUID();
      if (input.isDefault === true) {
        await this.clearOtherDefaults(tx, customerId, undefined);
      }
      await tx.repository<AddressRow>('customerAddresses').createOne({
        values: {
          id,
          customerId,
          address: input.address.trim(),
          isDefault: input.isDefault ?? false,
          status: 'active',
          createdAt: now,
          updatedAt: now,
        },
      });
      await logOperation(
        tx,
        op,
        'customers',
        {
          docId: customerId,
          docNo: row.customer.code,
          action: 'add_address',
          changeSummary: {
            changed: [
              { field: 'address', after: input.address.trim() },
              { field: 'isDefault', after: input.isDefault ?? false },
              { field: 'status', after: 'active' },
            ],
          },
        },
        ADDRESS_WHITELIST,
        ADDRESS_SENSITIVE,
      );
      return addressRecord((await tx.repository<AddressRow>('customerAddresses').findOne({
        filter: { id },
      }))!);
    });
  }

  private async addressOf(
    connection: DatabaseConnection,
    customerId: string,
    addressId: string,
  ): Promise<AddressRow | undefined> {
    const row = await connection
      .repository<AddressRow>('customerAddresses')
      .findOne({ filter: { id: addressId, customerId } });
    return row === undefined || row === null ? undefined : row;
  }

  private async clearOtherDefaults(
    tx: DatabaseConnection,
    customerId: string,
    exceptId: string | undefined,
  ): Promise<void> {
    const rows = await tx
      .repository<AddressRow>('customerAddresses')
      .findMany({ filter: { customerId, isDefault: true } });
    for (const row of rows) {
      if (row.id === exceptId) continue;
      await tx.repository<AddressRow>('customerAddresses').updateOne({
        filter: { id: row.id },
        values: { isDefault: false },
      });
    }
  }

  public async updateAddress(
    customerId: string,
    addressId: string,
    input: UpdateAddressInput,
    op?: PartyOperationContext,
  ): Promise<PartyAddressRecord> {
    return await this.database.transaction(async (tx) => {
      const row = await this.load(tx, customerId);
      if (row === undefined) return fail('not-found');
      const address = await this.addressOf(tx, customerId, addressId);
      if (address === undefined) return fail('address-not-found', addressId);
      const values: Record<string, unknown> = {};
      for (const key of ['address', 'isDefault', 'status'] as const) {
        if (hasOwn(input, key)) {
          values[key] = (input as unknown as Record<string, unknown>)[key];
        }
      }
      if (Object.keys(values).length === 0) return fail('invalid-update');
      if (values.isDefault === true) {
        await this.clearOtherDefaults(tx, customerId, addressId);
      }
      const { record } = await tx.repository<AddressRow>('customerAddresses').updateOne({
        filter: { id: addressId, customerId },
        values: { ...values, updatedAt: new Date() },
      });
      await logOperation(
        tx,
        op,
        'customers',
        {
          docId: customerId,
          docNo: row.customer.code,
          action: 'update_address',
          changeSummary: {
            changed: changesOf(address as unknown as Record<string, unknown>, values),
          },
        },
        ADDRESS_WHITELIST,
        ADDRESS_SENSITIVE,
      );
      return addressRecord(record);
    });
  }

  /**
   * P0：删除交货地址。按 customerId 限定，别的档案的 id 回 address-not-found；
   * 删默认地址时把该客户其余行的 isDefault 一并置假（地址表没有档案级默认指针）。
   */
  public async deleteAddress(
    customerId: string,
    addressId: string,
    op?: PartyOperationContext,
  ): Promise<void> {
    return await this.database.transaction(async (tx) => {
      const row = await this.load(tx, customerId);
      if (row === undefined) return fail('not-found');
      const address = await this.addressOf(tx, customerId, addressId);
      if (address === undefined) return fail('address-not-found', addressId);
      if (address.isDefault) {
        const defaultRows = await tx
          .repository<AddressRow>('customerAddresses')
          .findMany({ filter: { customerId, isDefault: true } });
        for (const entry of defaultRows) {
          await tx.repository<AddressRow>('customerAddresses').updateOne({
            filter: { id: entry.id },
            values: { isDefault: false },
          });
        }
      }
      await tx.repository<AddressRow>('customerAddresses').deleteOne({
        filter: { id: addressId, customerId },
      });
      await logOperation(
        tx,
        op,
        'customers',
        {
          docId: customerId,
          docNo: row.customer.code,
          action: 'remove_address',
          changeSummary: {
            changed: [
              { field: 'address', before: address.address },
              { field: 'isDefault', before: address.isDefault },
              { field: 'status', before: address.status },
            ],
          },
        },
        ADDRESS_WHITELIST,
        ADDRESS_SENSITIVE,
      );
    });
  }
}

class SupplierService {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly codes: CodeService,
    private readonly employees: EmployeeService,
    private readonly docFiles: DocFiles,
  ) {}

  private async knex(): Promise<Knex> {
    return await this.database.connection().client<Knex>();
  }

  private listBase(knex: Knex, query: SupplierListQuery): Knex.QueryBuilder {
    const base = knex('suppliers as c')
      .join('business_entities as e', 'e.id', 'c.entity_id')
      .leftJoin('contacts as pc', 'pc.id', 'c.primary_contact_id')
      .select(
        'c.id as id',
        'c.code as code',
        'c.supplier_group_code as group_code',
        'c.buyer_user_id as person_user_id',
        'c.status as status',
        'c.note as note',
        'c.legacy_account as legacy_account',
        'c.hidden_from_mall as hidden_from_mall',
        'c.is_recommended as is_recommended',
        'c.created_at as created_at',
        'c.updated_at as updated_at',
        'e.name as name',
        'e.phone as phone',
        'e.email as email',
        'pc.name as pc_name',
        'pc.phone as pc_phone',
        'pc.title as pc_title',
      );
    if (query.group !== undefined) void base.where('c.supplier_group_code', query.group);
    if (query.buyer !== undefined) void base.where('c.buyer_user_id', query.buyer);
    // 复刻补齐（第三批，R-015）：displayStatus 与 status 同义；自定义字段按名称 + 值
    // 精确匹配（jsonb 包含），列是 json，先转 jsonb 再比对。
    if (query.displayStatus !== undefined) void base.where('c.status', query.displayStatus);
    if (query.customFieldName !== undefined && query.customFieldValue !== undefined) {
      void base.whereRaw('(c.custom_fields)::jsonb @> ?::jsonb', [
        JSON.stringify([{ name: query.customFieldName, value: query.customFieldValue }]),
      ]);
    }
    if (query.status !== undefined) void base.where('c.status', query.status);
    termFilters(base, { name: 'e', code: 'c' }, query.q);
    return base;
  }

  /** 路由传进来的授权视图：由它决定是否查询采购订单数，仓储自己不猜权限。 */
  public async list(
    query: SupplierListQuery,
    auth: { readonly canViewOrders: () => Promise<boolean> },
  ): Promise<{
    readonly items: readonly SupplierListRow[];
    readonly total: number;
  }> {
    const knex = await this.knex();
    const base = this.listBase(knex, query);
    const total = await countOf(base);
    const { start, take } = pageOf(query);
    const rows = (await base
      .clone()
      .orderBy('c.code', 'asc')
      .limit(take)
      .offset(start)) as ListRow[];
    const names = await namesOf(
      this.employees,
      rows.map((row) => row.person_user_id),
    );
    // 没有 purchaseOrders.view 时既不查采购订单，也不把这一列写进回包。
    const counts = (await auth.canViewOrders())
      ? await relatedCounts(
          knex,
          'purchase_orders',
          'supplier_id',
          rows.map((row) => row.id),
        )
      : undefined;
    return {
      items: rows.map((row) => ({
        id: row.id,
        code: row.code,
        name: row.name,
        phone: row.phone ?? null,
        email: row.email ?? null,
        group: row.group_code ?? null,
        buyer: row.person_user_id === null
          ? null
          : { userId: row.person_user_id, name: names.get(row.person_user_id) ?? null },
        primaryContact: primaryContactOf(row),
        status: (row.status ?? 'active') as PartyStatus,
        legacyAccount: row.legacy_account ?? null,
        hiddenFromMall: row.hidden_from_mall ?? null,
        isRecommended: row.is_recommended ?? null,
        ...(counts === undefined ? {} : { relatedOrderCount: counts.get(row.id) ?? 0 }),
        createdAt: iso(row.created_at),
        updatedAt: iso(row.updated_at),
      })),
      total,
    };
  }

  public async options(query: PartyOptionsQuery): Promise<{
    readonly items: readonly PartyOption[];
    readonly total: number;
  }> {
    const knex = await this.knex();
    const base = knex('suppliers as c')
      .join('business_entities as e', 'e.id', 'c.entity_id')
      .select('c.id as id', 'c.code as code', 'e.name as name')
      .where('c.status', 'active');
    termFilters(base, { name: 'e', code: 'c' }, query.q);
    const total = await countOf(base);
    const { start, take } = pageOf(query);
    const rows = (await base.clone().orderBy('c.code', 'asc').limit(take).offset(start)) as {
      readonly id: string;
      readonly code: string;
      readonly name: string;
    }[];
    return { items: rows.map((row) => ({ id: row.id, code: row.code, name: row.name })), total };
  }

  private async load(
    connection: DatabaseConnection,
    id: string,
  ): Promise<{ readonly supplier: SupplierRow; readonly entity: EntityRow } | undefined> {
    const supplier = await connection
      .repository<SupplierRow>('suppliers')
      .findOne({ filter: { id } });
    if (supplier === undefined || supplier === null) return undefined;
    const entity = await connection
      .repository<EntityRow>('businessEntities')
      .findOne({ filter: { id: supplier.entityId } });
    if (entity === undefined || entity === null) return undefined;
    return { supplier, entity };
  }

  private async contactsOf(
    connection: DatabaseConnection,
    id: string,
  ): Promise<readonly ContactRow[]> {
    const rows = await connection
      .repository<ContactRow>('contacts')
      .findMany({ filter: { ownerId: id } });
    return rows
      .filter((row) => row.ownerType === 'supplier')
      .sort((left, right) => {
        if (left.isPrimary !== right.isPrimary) return left.isPrimary ? -1 : 1;
        return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
      });
  }

  /** 与档案保存同一事务整组绑定；文件非法按 R-008 的规则码收口成 422。 */
  private async bindFiles(
    connection: DatabaseConnection,
    id: string,
    fileIds: readonly string[] | undefined,
    uploaderId: string,
  ): Promise<void> {
    if (fileIds === undefined) return;
    try {
      await this.docFiles.bind(
        await connection.client<Knex>(), 'supplier', id, fileIds, uploaderId,
      );
    } catch (error) {
      if (error instanceof DocFileRuleError) return fail('file-invalid', error.code);
      throw error;
    }
  }

  private async render(
    connection: DatabaseConnection,
    id: string,
  ): Promise<SupplierDetailView> {
    const row = await this.load(connection, id);
    if (row === undefined) return fail('not-found');
    const knex = await connection.client<Knex>();
    const [contacts, names, alsoCustomer, files] = await Promise.all([
      this.contactsOf(connection, id),
      namesOf(this.employees, [row.supplier.buyerUserId]),
      hasArchive(connection, 'customers', row.entity.id),
      this.docFiles.filesOf(knex, 'supplier', id),
    ]);
    return {
      id: row.supplier.id,
      code: row.supplier.code,
      name: row.entity.name,
      entity: entityRecord(row.entity),
      group: row.supplier.supplierGroupCode ?? null,
      buyer: row.supplier.buyerUserId === null
        ? null
        : {
            userId: row.supplier.buyerUserId,
            name: names.get(row.supplier.buyerUserId) ?? null,
          },
      payeeAccountNo: row.supplier.payeeAccountNo ?? null,
      payeeBankName: row.supplier.payeeBankName ?? null,
      payeeBankCode: row.supplier.payeeBankCode ?? null,
      note: row.supplier.note ?? null,
      status: row.supplier.status,
      legalPerson: row.supplier.legalPerson ?? null,
      legacyAccount: row.supplier.legacyAccount ?? null,
      hiddenFromMall: row.supplier.hiddenFromMall ?? null,
      isRecommended: row.supplier.isRecommended ?? null,
      customFields: row.supplier.customFields ?? null,
      files,
      contacts: contacts.map(contactRecord),
      createdAt: iso(row.supplier.createdAt),
      updatedAt: iso(row.supplier.updatedAt),
      alsoCustomer,
    };
  }

  public async detail(id: string): Promise<SupplierDetailView | undefined> {
    try {
      return await this.render(this.database.connection(), id);
    } catch (error) {
      if (error instanceof PartyRuleError && error.code === 'not-found') return undefined;
      throw error;
    }
  }

  public async create(
    input: CreateSupplierInput,
    actorId?: string,
    op?: PartyOperationContext,
  ): Promise<SupplierDetailView> {
    return await this.database.transaction(async (tx) => {
      const now = new Date();
      const group = text(input.group);
      const buyer = text(input.buyerUserId);
      if (group !== null) await assertDict(tx, 'supplier_group', group);
      if (buyer !== null) await assertPerson(this.employees, buyer);
      const replica = await assertSupplierReplica(
        input as unknown as Record<string, unknown>,
      );

      let entityId: string;
      let resolvedName: string;
      let linkedExistingEntity = false;
      if (input.entityId !== undefined) {
        const given = (['name', 'taxId', 'address', 'phone', 'email', 'entityType'] as const)
          .filter((key) => (input as unknown as Record<string, unknown>)[key] !== null &&
            (input as unknown as Record<string, unknown>)[key] !== undefined);
        if (given.length > 0) return fail('entity-args-conflict', given.join(','));
        const entity = await tx
          .repository<EntityRow>('businessEntities')
          .findOne({ filter: { id: input.entityId } });
        if (entity === undefined || entity === null) return fail('entity-not-found', input.entityId);
        entityId = entity.id;
        resolvedName = entity.name;
        linkedExistingEntity = true;
      } else {
        const name = text(input.name);
        if (name === null) return fail('invalid-name');
        const taxId = text(input.taxId);
        const existing = await findEntity(tx, name, taxId);
        if (existing !== undefined) {
          entityId = existing.id;
          resolvedName = existing.name;
          linkedExistingEntity = true;
        } else {
          resolvedName = name;
          entityId = randomUUID();
          try {
            await tx.repository<EntityRow>('businessEntities').createOne({
              values: {
                id: entityId,
                name,
                entityType: input.entityType ?? 'company',
                unifiedCreditCode: taxId,
                registeredAddress: input.address ?? null,
                phone: input.phone ?? null,
                email: input.email ?? null,
                createdAt: now,
                updatedAt: now,
              },
            });
          } catch (error) {
            // 并发两次同名同税号建单：后到的那次撞唯一约束，回 409（与同实体同侧重复建同一个码），不许 500。
            if (isUniqueConstraintViolation(error)) return fail('entity-conflict', taxId ?? name);
            throw error;
          }
        }
      }

      if (await hasArchive(tx, 'suppliers', entityId)) {
        return fail('entity-conflict', entityId);
      }
      // 同一实体的客户档案已经存在时沿用它的 id（两张表主键互不冲突）。
      const id = await archiveIdForEntity(tx, 'customers', entityId) ?? randomUUID();
      const code = await this.codes.nextCode(tx, CODE_PREFIXES.supplier);
      try {
        await tx.repository<SupplierRow>('suppliers').createOne({
          values: {
            id,
            entityId,
            code,
            supplierGroupCode: group,
            buyerUserId: buyer,
            payeeAccountNo: input.payeeAccountNo ?? null,
            payeeBankName: input.payeeBankName ?? null,
            payeeBankCode: input.payeeBankCode ?? null,
            note: input.note ?? null,
            status: 'active',
            ...replica,
            // RS-PUR-007：不填就是未设置；空值不回填成 false。
            hiddenFromMall: input.hiddenFromMall ?? null,
            isRecommended: input.isRecommended ?? null,
            primaryContactId: null,
            createdById: actorId ?? null,
            createdAt: now,
            updatedAt: now,
          },
        });
      } catch (error) {
        // 同 entityId 的并发请求：唯一约束或沿用另一侧 id 撞主键，一律映射成既有 409。
        if (isUniqueConstraintViolation(error)) return fail('entity-conflict', entityId);
        throw error;
      }
      await this.bindFiles(tx, id, input.fileIds, actorId ?? op?.actor.actorId ?? '');
      await logOperation(
        tx,
        op,
        'suppliers',
        {
          docId: id,
          docNo: code,
          action: 'create',
          changeSummary: {
            changed: [
              { field: 'name', after: resolvedName },
              ...([
                'group', 'buyerUserId', 'note', 'taxId', 'phone', 'email', 'address',
                'payeeAccountNo', 'payeeBankName', 'payeeBankCode',
                'legalPerson', 'legacyAccount', 'hiddenFromMall', 'isRecommended',
                'customFields',
              ] as const)
                .filter((field) => (input as unknown as Record<string, unknown>)[field] !== undefined)
                .map((field) => ({
                  field,
                  after: (input as unknown as Record<string, unknown>)[field] ?? null,
                })),
            ],
          },
        },
        SUPPLIER_WHITELIST,
        SUPPLIER_SENSITIVE,
      );
      const detail = await this.render(tx, id);
      const alsoCustomer = await hasArchive(tx, 'customers', entityId);
      return {
        ...detail,
        linkedExistingEntity,
        linkedEntityIsCustomer: alsoCustomer,
      };
    });
  }

  public async update(
    id: string,
    input: UpdateSupplierInput,
    op?: PartyOperationContext,
  ): Promise<SupplierDetailView> {
    return await this.database.transaction(async (tx) => {
      const row = await this.load(tx, id);
      if (row === undefined) return fail('not-found');
      const raw = input as unknown as Record<string, unknown>;
      if (Object.keys(raw).length === 0) return fail('invalid-update');
      const group = hasOwn(raw, 'group') ? text(input.group) : undefined;
      if (group !== undefined && group !== null) {
        await assertDict(tx, 'supplier_group', group);
      }
      const buyer = hasOwn(raw, 'buyerUserId') ? text(input.buyerUserId) : undefined;
      if (buyer !== undefined && buyer !== null) {
        await assertPerson(this.employees, buyer);
      }
      const replica = await assertSupplierReplica(
        input as unknown as Record<string, unknown>,
      );
      const now = new Date();
      const before: Record<string, unknown> = {
        name: row.entity.name,
        taxId: row.entity.unifiedCreditCode,
        address: row.entity.registeredAddress,
        phone: row.entity.phone,
        email: row.entity.email,
        group: row.supplier.supplierGroupCode,
        buyerUserId: row.supplier.buyerUserId,
        payeeAccountNo: row.supplier.payeeAccountNo,
        payeeBankName: row.supplier.payeeBankName,
        payeeBankCode: row.supplier.payeeBankCode,
        note: row.supplier.note,
        status: row.supplier.status,
        legacyAccount: row.supplier.legacyAccount,
        hiddenFromMall: row.supplier.hiddenFromMall,
        isRecommended: row.supplier.isRecommended,
      };
      const entityValues: Record<string, unknown> = {};
      const valuesForLog: Record<string, unknown> = {};
      if (hasOwn(raw, 'name')) {
        const name = text(input.name);
        if (name === null) return fail('invalid-name');
        entityValues.name = name;
        valuesForLog.name = name;
      }
      for (const [key, column] of [
        ['taxId', 'unifiedCreditCode'],
        ['address', 'registeredAddress'],
        ['phone', 'phone'],
        ['email', 'email'],
      ] as const) {
        if (hasOwn(raw, key)) {
          entityValues[column] = raw[key];
          valuesForLog[key] = raw[key];
        }
      }
      const archiveValues: Record<string, unknown> = {};
      if (group !== undefined) {
        archiveValues.supplierGroupCode = group;
        valuesForLog.group = group;
      }
      for (const key of [
        'buyerUserId', 'payeeAccountNo', 'payeeBankName', 'payeeBankCode', 'note', 'status',
      ] as const) {
        if (hasOwn(raw, key)) {
          archiveValues[key] = raw[key];
          valuesForLog[key] = raw[key];
        }
      }
      for (const [field, value] of Object.entries(replica)) {
        archiveValues[field] = value;
        valuesForLog[field] = value;
      }
      // RS-PUR-007：只接受布尔或 null；只改发来的那一个键，不连带改另一个。
      for (const key of ['hiddenFromMall', 'isRecommended'] as const) {
        const value = raw[key];
        if (value !== undefined && typeof value !== 'boolean' && value !== null)
          return fail('invalid-update');
        if (hasOwn(raw, key)) {
          archiveValues[key] = value ?? null;
          valuesForLog[key] = value ?? null;
        }
      }
      if (Object.keys(entityValues).length > 0) {
        try {
          await tx.repository<EntityRow>('businessEntities').updateOne({
            filter: { id: row.entity.id },
            values: { ...entityValues, updatedAt: now },
          });
        } catch (error) {
          if (isUniqueConstraintViolation(error)) return fail('entity-conflict');
          throw error;
        }
      }
      if (Object.keys(archiveValues).length > 0) {
        await tx.repository<SupplierRow>('suppliers').updateOne({
          filter: { id },
          values: { ...archiveValues, updatedAt: now },
        });
      }
      await this.bindFiles(tx, id, input.fileIds, op?.actor.actorId ?? '');
      await logOperation(
        tx,
        op,
        'suppliers',
        {
          docId: id,
          docNo: row.supplier.code,
          action: 'update',
          changeSummary: { changed: changesOf(before, valuesForLog) },
        },
        SUPPLIER_WHITELIST,
        SUPPLIER_SENSITIVE,
      );
      const detail = await this.render(tx, id);
      return { ...detail, sharedWithCustomer: await hasArchive(tx, 'customers', row.entity.id) };
    });
  }

  private async setPrimary(
    tx: DatabaseConnection,
    id: string,
    contactId: string,
    now: Date,
  ): Promise<void> {
    const rows = await tx
      .repository<ContactRow>('contacts')
      .findMany({ filter: { ownerId: id, isPrimary: true } });
    for (const row of rows) {
      if (row.ownerType !== 'supplier' || row.id === contactId) continue;
      await tx.repository<ContactRow>('contacts').updateOne({
        filter: { id: row.id },
        values: { isPrimary: false, updatedAt: now },
      });
    }
    await tx.repository<ContactRow>('contacts').updateOne({
      filter: { id: contactId },
      values: { isPrimary: true, updatedAt: now },
    });
    await tx.repository<SupplierRow>('suppliers').updateOne({
      filter: { id },
      values: { primaryContactId: contactId, updatedAt: now },
    });
  }

  public async createContact(
    supplierId: string,
    input: CreateContactInput,
    op?: PartyOperationContext,
  ): Promise<PartyContactRecord> {
    return await this.database.transaction(async (tx) => {
      const row = await this.load(tx, supplierId);
      if (row === undefined) return fail('not-found');
      const now = new Date();
      const replica = await assertContactReplica(
        tx,
        input as unknown as Record<string, unknown>,
      );
      const id = randomUUID();
      await tx.repository<ContactRow>('contacts').createOne({
        values: {
          id,
          ownerType: 'supplier',
          ownerId: supplierId,
          name: input.name.trim(),
          title: input.title ?? null,
          phone: input.phone ?? null,
          email: input.email ?? null,
          isPrimary: false,
          socialMediaType: null,
          socialAccount: null,
          department: null,
          decisionRole: null,
          ...replica,
          createdAt: now,
          updatedAt: now,
        },
      });
      if (input.isPrimary === true) {
        await this.setPrimary(tx, supplierId, id, now);
      }
      await logOperation(
        tx,
        op,
        'suppliers',
        {
          docId: supplierId,
          docNo: row.supplier.code,
          action: 'add_contact',
          changeSummary: {
            changed: [
              { field: 'name', after: input.name.trim() },
              { field: 'title', after: input.title ?? null },
              { field: 'phone', after: input.phone ?? null },
              { field: 'email', after: input.email ?? null },
              { field: 'isPrimary', after: input.isPrimary ?? false },
              ...Object.entries(replica).map(([field, after]) => ({ field, after })),
            ],
          },
        },
        CONTACT_WHITELIST,
        CONTACT_SENSITIVE,
      );
      return contactRecord((await tx.repository<ContactRow>('contacts').findOne({
        filter: { id },
      }))!);
    });
  }

  public async updateContact(
    supplierId: string,
    contactId: string,
    input: UpdateContactInput,
    op?: PartyOperationContext,
  ): Promise<PartyContactRecord> {
    return await this.database.transaction(async (tx) => {
      const row = await this.load(tx, supplierId);
      if (row === undefined) return fail('not-found');
      const contact = await tx
        .repository<ContactRow>('contacts')
        .findOne({ filter: { id: contactId } });
      if (
        contact === undefined || contact === null ||
        contact.ownerType !== 'supplier' || contact.ownerId !== supplierId
      ) {
        return fail('contact-not-found', contactId);
      }
      const values: Record<string, unknown> = {};
      for (const key of ['name', 'title', 'phone', 'email', 'isPrimary'] as const) {
        if (hasOwn(input, key)) {
          values[key] = (input as unknown as Record<string, unknown>)[key];
        }
      }
      Object.assign(
        values,
        await assertContactReplica(tx, input as unknown as Record<string, unknown>),
      );
      if (Object.keys(values).length === 0) return fail('invalid-update');
      const now = new Date();
      const before = {
        name: contact.name,
        title: contact.title,
        phone: contact.phone,
        email: contact.email,
        isPrimary: contact.isPrimary,
      };
      if (values.isPrimary === false && contact.isPrimary) {
        await tx.repository<SupplierRow>('suppliers').updateOne({
          filter: { id: supplierId },
          values: { primaryContactId: null, updatedAt: now },
        });
      }
      const { record } = await tx.repository<ContactRow>('contacts').updateOne({
        filter: { id: contactId },
        values: { ...values, updatedAt: now },
      });
      if (values.isPrimary === true) {
        await this.setPrimary(tx, supplierId, contactId, now);
      }
      await logOperation(
        tx,
        op,
        'suppliers',
        {
          docId: supplierId,
          docNo: row.supplier.code,
          action: 'update_contact',
          changeSummary: { changed: changesOf(before, values) },
        },
        CONTACT_WHITELIST,
        CONTACT_SENSITIVE,
      );
      return contactRecord(record);
    });
  }

  /** P0：删除供应商联系人，规则与客户侧同形：按 ownerId 限定、删主联系人清档案指针、写操作记录。 */
  public async deleteContact(
    supplierId: string,
    contactId: string,
    op?: PartyOperationContext,
  ): Promise<void> {
    return await this.database.transaction(async (tx) => {
      const row = await this.load(tx, supplierId);
      if (row === undefined) return fail('not-found');
      const contact = await tx
        .repository<ContactRow>('contacts')
        .findOne({ filter: { id: contactId } });
      if (
        contact === undefined || contact === null ||
        contact.ownerType !== 'supplier' || contact.ownerId !== supplierId
      ) {
        return fail('contact-not-found', contactId);
      }
      const now = new Date();
      if (contact.isPrimary || row.supplier.primaryContactId === contactId) {
        const primaryRows = await tx
          .repository<ContactRow>('contacts')
          .findMany({ filter: { ownerId: supplierId, isPrimary: true } });
        for (const entry of primaryRows) {
          if (entry.ownerType !== 'supplier') continue;
          await tx.repository<ContactRow>('contacts').updateOne({
            filter: { id: entry.id },
            values: { isPrimary: false, updatedAt: now },
          });
        }
        await tx.repository<SupplierRow>('suppliers').updateOne({
          filter: { id: supplierId },
          values: { primaryContactId: null, updatedAt: now },
        });
      }
      await tx.repository<ContactRow>('contacts').deleteOne({ filter: { id: contactId } });
      await logOperation(
        tx,
        op,
        'suppliers',
        {
          docId: supplierId,
          docNo: row.supplier.code,
          action: 'remove_contact',
          changeSummary: {
            changed: [
              { field: 'name', before: contact.name },
              { field: 'title', before: contact.title },
              { field: 'phone', before: contact.phone },
              { field: 'email', before: contact.email },
              { field: 'isPrimary', before: contact.isPrimary },
              { field: 'socialMediaType', before: contact.socialMediaType },
              { field: 'socialAccount', before: contact.socialAccount },
              { field: 'department', before: contact.department },
              { field: 'decisionRole', before: contact.decisionRole },
            ],
          },
        },
        CONTACT_WHITELIST,
        CONTACT_SENSITIVE,
      );
    });
  }
}

const CUSTOMER_WHITELIST: readonly string[] = [
  'name', 'group', 'note', 'tradeType', 'sourceCode', 'levelCode', 'sizeCode',
  'tagCodes', 'followUpStatusCode', 'customFields',
];
const CUSTOMER_SENSITIVE: readonly string[] = [
  'phone', 'email', 'address', 'taxId', 'salespersonUserId',
  'alias', 'website', 'legalPerson', 'lastContactAt', 'legacyAccount',
];
const SUPPLIER_WHITELIST: readonly string[] = [
  'name', 'group', 'note', 'status', 'customFields', 'hiddenFromMall', 'isRecommended',
];
// 法人姓名是自然人名，操作记录里只记「改过」（与客户侧同口径）。
const SUPPLIER_SENSITIVE: readonly string[] = [
  'phone', 'email', 'address', 'taxId', 'buyerUserId',
  'payeeAccountNo', 'payeeBankName', 'payeeBankCode', 'legalPerson', 'legacyAccount',
];
const CONTACT_WHITELIST: readonly string[] = [
  'title', 'isPrimary', 'socialMediaType', 'department', 'decisionRole',
];
const CONTACT_SENSITIVE: readonly string[] = ['name', 'phone', 'email', 'socialAccount'];
const ADDRESS_WHITELIST: readonly string[] = ['isDefault', 'status'];
const ADDRESS_SENSITIVE: readonly string[] = ['address'];

export const customerServiceToken: ServiceToken<CustomerService> =
  createServiceToken<CustomerService>('app/customer-service');
export const supplierServiceToken: ServiceToken<SupplierService> =
  createServiceToken<SupplierService>('app/supplier-service');

export { CustomerService, SupplierService };

export default class PartyProfilesProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.party-profiles';

  public override register(): void {
    this.app.container.singleton(customerServiceToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      const codes = this.app.container.resolve(codeServiceToken);
      const employees = this.app.container.resolve(employeeServiceToken);
      const docFiles = this.app.container.resolve(docFilesToken);
      return new CustomerService(database, codes, employees, docFiles);
    });
    this.app.container.singleton(supplierServiceToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      const codes = this.app.container.resolve(codeServiceToken);
      const employees = this.app.container.resolve(employeeServiceToken);
      const docFiles = this.app.container.resolve(docFilesToken);
      return new SupplierService(database, codes, employees, docFiles);
    });
  }
}
