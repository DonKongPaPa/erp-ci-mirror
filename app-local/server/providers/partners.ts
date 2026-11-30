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
import { employeeServiceToken, type EmployeeService } from './employee-service.js';

/**
 * R-096 第一片：往来单位的适配层。
 *
 * 库里的结构是三层 —— businessEntities（公司信息一份）、customers / suppliers（两张
 * 档案，id 沿用原 partners.id）、contacts（联系人按档案归属）、customerAddresses。
 * 旧页面与端点下线后，这份服务只留给 CSV 导入工具复用其事务写入与实体合并规则；
 * 不再有 HTTP 调用方。
 *
 * - `isCustomer` / `isSupplier` 由「id 在哪张档案表里」得出；双向单位两张表同一个 id。
 * - 名称、税号、注册地址、电话、邮箱读写实体；编码、状态、备注、分组与人员列读写档案。
 *   调用者持哪一侧，`code` / `status` / `note` 就取哪一侧的档案（两侧都持时取客户档案），
 *   与按侧裁列的口径一致。
 * - `contactName` 没有独立列：它对应主联系人（primaryContactId 指向的联系人行）。
 *   老数据迁移时把 contactName 补成联系人并回填；本服务写它时同步到该单位的每张档案。
 * - 联系人按档案各存一份：双向单位的两份档案各有一条；本服务的增改同时写两份，
 *   读详情时按内容去重，旧页面看到的仍是一条。
 * - 建单位时按迁移的同一套规则自动挂到已有实体：税号都有且相同，或都没有税号时名称
 *   完全相同。只挂接、不覆盖已有实体的信息（实体信息一份，改一处两边一起变）。
 */
export type PartnerStatus = 'active' | 'inactive';
export type PartnerKindResource = 'customers' | 'suppliers';
export type PartnerSide = 'customers' | 'suppliers';

export type PartnerRuleCode =
  | 'kind-required'
  | 'invalid-name'
  | 'code-taken'
  | 'partner-not-found'
  | 'partner-inactive'
  | 'contact-not-found'
  | 'invalid-update'
  | 'dict-code-invalid'
  | 'person-invalid'
  | 'address-not-found'
  | 'entity-conflict';

export class PartnerRuleError extends Error {
  public constructor(
    readonly code: PartnerRuleCode,
    readonly detail?: string,
  ) {
    super(detail ?? `Partner rule violated: ${code}`);
    this.name = 'PartnerRuleError';
  }
}

function fail(code: PartnerRuleCode, detail?: string): never {
  throw new PartnerRuleError(code, detail);
}

/** 主档的业务列；createdById 只在库里，不进任何响应。 */
export interface PartnerRecord {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly isCustomer: boolean;
  readonly isSupplier: boolean;
  readonly status: PartnerStatus;
  readonly contactName: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly address: string | null;
  readonly taxId: string | null;
  readonly note: string | null;
  readonly createdAt: string | Date;
  readonly updatedAt: string | Date;
}

export interface ContactRecord {
  readonly id: string;
  readonly partnerId: string;
  readonly name: string;
  readonly title: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly isPrimary: boolean;
}

/** 人员的对外形状只有两列：账号标识与姓名，不含邮箱、工号、部门、用户名。 */
export interface PersonRef {
  readonly userId: string;
  readonly name: string | null;
}

export type AddressStatus = 'active' | 'inactive';

export interface AddressRecord {
  readonly id: string;
  readonly partnerId: string;
  readonly address: string;
  readonly isDefault: boolean;
  readonly status: AddressStatus;
  readonly createdAt: string | Date;
  readonly updatedAt: string | Date;
}

/** 库里的一张档案：客户档案比供应商少收款三列、采购员与状态列；两者都有主联系人。 */
interface CustomerRow {
  readonly id: string;
  readonly entityId: string;
  readonly code: string;
  readonly customerGroupCode: string | null;
  readonly salespersonUserId: string | null;
  readonly note: string | null;
  /** 客户的 status 列已在第五片删除；读旧形状时缺失一律按 active 处理。 */
  readonly status?: PartnerStatus;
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
  readonly status: PartnerStatus;
  readonly primaryContactId: string | null;
  readonly createdById: string | null;
  readonly createdAt: string | Date;
  readonly updatedAt: string | Date;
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

/** 设计里的联系人归属值：单数 customer / supplier（与迁移一致）。 */
type ContactOwnerType = 'customer' | 'supplier';
const CONTACT_OWNER: Readonly<Record<PartnerKindResource, ContactOwnerType>> = {
  customers: 'customer',
  suppliers: 'supplier',
};
const CONTACT_SIDE: Readonly<Record<ContactOwnerType, PartnerKindResource>> = {
  customer: 'customers',
  supplier: 'suppliers',
};

interface ContactRow {
  readonly id: string;
  readonly ownerType: ContactOwnerType;
  readonly ownerId: string;
  readonly name: string;
  readonly title: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly isPrimary: boolean;
  readonly createdAt: string | Date;
  readonly updatedAt: string | Date;
}

interface CustomerAddressRow {
  readonly id: string;
  readonly customerId: string;
  readonly address: string;
  readonly isDefault: boolean;
  readonly status: AddressStatus;
  readonly createdAt: string | Date;
  readonly updatedAt: string | Date;
}

/** 一个「往来单位」= 同 id 的客户档案 / 供应商档案 + 它们挂的实体。 */
interface CompositeRow {
  readonly id: string;
  readonly entity: EntityRow;
  readonly customer?: CustomerRow;
  readonly supplier?: SupplierRow;
}

/** 对外多出的键：人员列从原始账号标识换成 { userId, name }。 */
export interface PartnerExtraView {
  readonly customerGroupCode: string | null;
  readonly supplierGroupCode: string | null;
  readonly salesperson: PersonRef | null;
  readonly buyer: PersonRef | null;
  readonly payeeAccountNo: string | null;
  readonly payeeBankName: string | null;
  readonly payeeBankCode: string | null;
}

/** 按侧裁列后：只有值非空且属于调用者一侧的键才出现，老客户端看到的形状不变。 */
export type PartnerView = PartnerRecord & Partial<PartnerExtraView>;

export interface PartnerDetailView extends PartnerView {
  readonly contacts: readonly ContactRecord[];
  readonly addresses?: readonly AddressRecord[];
}

/** 服务内部先拼全列，再由 project 按侧裁。 */
type PartnerRawView = PartnerRecord & {
  readonly customerGroupCode: string | null;
  readonly supplierGroupCode: string | null;
  readonly salespersonUserId: string | null;
  readonly buyerUserId: string | null;
  readonly payeeAccountNo: string | null;
  readonly payeeBankName: string | null;
  readonly payeeBankCode: string | null;
};

/** 选项端点的窄行：只有标识、编码、名称，不含任何联系方式与人员列。 */
export interface PartnerOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface PartnerOptionsQuery {
  readonly kind?: 'customer' | 'supplier';
  readonly q?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface PartnerListQuery {
  readonly kind?: 'customer' | 'supplier';
  readonly q?: string;
  readonly status?: PartnerStatus;
  readonly customerGroupCode?: string;
  readonly supplierGroupCode?: string;
  readonly salespersonUserId?: string;
  readonly buyerUserId?: string;
  readonly page: number;
  readonly pageSize: number;
}

/** 七个新列都是可选；不属于本单位/调用者一侧的键在服务层被剥掉。 */
export interface PartnerExtraInput {
  readonly customerGroupCode?: string | null;
  readonly supplierGroupCode?: string | null;
  readonly salespersonUserId?: string | null;
  readonly buyerUserId?: string | null;
  readonly payeeAccountNo?: string | null;
  readonly payeeBankName?: string | null;
  readonly payeeBankCode?: string | null;
}

export interface CreatePartnerInput extends PartnerExtraInput {
  readonly name: string;
  readonly isCustomer: boolean;
  readonly isSupplier: boolean;
  readonly contactName?: string | null;
  readonly phone?: string | null;
  readonly email?: string | null;
  readonly address?: string | null;
  readonly taxId?: string | null;
  readonly note?: string | null;
}

export interface UpdatePartnerInput extends PartnerExtraInput {
  readonly name?: string;
  readonly status?: PartnerStatus;
  readonly contactName?: string | null;
  readonly phone?: string | null;
  readonly email?: string | null;
  readonly address?: string | null;
  readonly taxId?: string | null;
  readonly note?: string | null;
}

export interface CreateAddressInput {
  readonly address: string;
  readonly isDefault?: boolean;
}

export interface UpdateAddressInput {
  readonly address?: string;
  readonly isDefault?: boolean;
  readonly status?: AddressStatus;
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

export interface PartnerReader {
  list(
    query: PartnerListQuery,
    sides?: readonly PartnerSide[],
  ): Promise<{
    readonly items: readonly PartnerView[];
    readonly total: number;
  }>;
  detail(id: string, sides?: readonly PartnerSide[]): Promise<PartnerDetailView | undefined>;
  /** 搜索下拉专用：只拼窄列，不碰联系人、电话、地址与人员姓名。 */
  options(
    query: PartnerOptionsQuery,
    sides?: readonly PartnerSide[],
  ): Promise<{
    readonly items: readonly PartnerOption[];
    readonly total: number;
  }>;
}

export interface PartnerMutations {
  create(
    input: CreatePartnerInput,
    sides: readonly PartnerSide[],
    actorId?: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<PartnerView>;
  update(
    id: string,
    input: UpdatePartnerInput,
    sides: readonly PartnerSide[],
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<PartnerView>;
  createContact(
    partnerId: string,
    input: CreateContactInput,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<ContactRecord>;
  updateContact(
    partnerId: string,
    contactId: string,
    input: UpdateContactInput,
    op?: OperationContext,
  ): Promise<ContactRecord>;
  createAddress(
    partnerId: string,
    input: CreateAddressInput,
    op?: OperationContext,
  ): Promise<AddressRecord>;
  updateAddress(
    partnerId: string,
    addressId: string,
    input: UpdateAddressInput,
    op?: OperationContext,
  ): Promise<AddressRecord>;
}

const iso = (value: string | Date): string =>
  value instanceof Date ? value.toISOString() : String(value);

const text = (value: string | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

const ALL_SIDES: readonly PartnerSide[] = ['customers', 'suppliers'];

/** 旧意义上的「这个单位的那一栏」：谁在图里看得见就取谁，两侧都看得见取客户档案。 */
function displayedOf(
  row: CompositeRow,
  sides: readonly PartnerSide[],
): CustomerRow | SupplierRow | undefined {
  const customerVisible = row.customer !== undefined && sides.includes('customers');
  const supplierVisible = row.supplier !== undefined && sides.includes('suppliers');
  if (customerVisible) return row.customer;
  if (supplierVisible) return row.supplier;
  return row.customer ?? row.supplier;
}

/** 客户与供应商档案同形不同列；这里取公共的四个键。 */
function primaryContactIdOf(row: CompositeRow): string | null {
  return row.customer?.primaryContactId ?? row.supplier?.primaryContactId ?? null;
}

function view(
  row: CompositeRow,
  sides: readonly PartnerSide[],
  contactName: string | null,
): PartnerRawView {
  const display = displayedOf(row, sides);
  return {
    id: row.id,
    code: display?.code ?? '',
    name: row.entity.name,
    isCustomer: row.customer !== undefined,
    isSupplier: row.supplier !== undefined,
    status: display?.status ?? 'active',
    contactName,
    phone: row.entity.phone ?? null,
    email: row.entity.email ?? null,
    address: row.entity.registeredAddress ?? null,
    taxId: row.entity.unifiedCreditCode ?? null,
    note: display?.note ?? null,
    createdAt: iso(display?.createdAt ?? row.entity.createdAt),
    updatedAt: iso(display?.updatedAt ?? row.entity.updatedAt),
    customerGroupCode: row.customer?.customerGroupCode ?? null,
    supplierGroupCode: row.supplier?.supplierGroupCode ?? null,
    salespersonUserId: row.customer?.salespersonUserId ?? null,
    buyerUserId: row.supplier?.buyerUserId ?? null,
    payeeAccountNo: row.supplier?.payeeAccountNo ?? null,
    payeeBankName: row.supplier?.payeeBankName ?? null,
    payeeBankCode: row.supplier?.payeeBankCode ?? null,
  };
}

function viewContact(row: ContactRow): ContactRecord {
  return {
    id: row.id,
    partnerId: row.ownerId,
    name: row.name,
    title: row.title ?? null,
    phone: row.phone ?? null,
    email: row.email ?? null,
    isPrimary: Boolean(row.isPrimary),
  };
}

function viewAddress(row: CustomerAddressRow): AddressRecord {
  return {
    id: row.id,
    partnerId: row.customerId,
    address: row.address,
    isDefault: Boolean(row.isDefault),
    status: row.status,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

/**
 * 按调用者的一侧裁列：客户侧键只在「本单位是客户且持 customers」时出现，供应商侧同理。
 * 人员列只回 { userId, name }；值为空的键不出现，老客户端读老行看到的形状不变。
 */
function project(
  row: PartnerRawView,
  sides: readonly PartnerSide[],
  names: ReadonlyMap<string, string | null>,
): PartnerView {
  const {
    customerGroupCode,
    supplierGroupCode,
    salespersonUserId,
    buyerUserId,
    payeeAccountNo,
    payeeBankName,
    payeeBankCode,
    ...base
  } = row;
  const result: Record<string, unknown> = { ...base };
  const put = (key: string, value: unknown): void => {
    if (value !== null && value !== undefined) {
      result[key] = value;
    }
  };
  const person = (userId: string): PersonRef => ({
    userId,
    name: names.get(userId) ?? null,
  });
  if (row.isCustomer && sides.includes('customers')) {
    put('customerGroupCode', customerGroupCode);
    if (salespersonUserId !== null) {
      put('salesperson', person(salespersonUserId));
    }
  }
  if (row.isSupplier && sides.includes('suppliers')) {
    put('supplierGroupCode', supplierGroupCode);
    if (buyerUserId !== null) {
      put('buyer', person(buyerUserId));
    }
    put('payeeAccountNo', payeeAccountNo);
    put('payeeBankName', payeeBankName);
    put('payeeBankCode', payeeBankCode);
  }
  return result as unknown as PartnerView;
}

/** R-079 接入：路由传来的会话操作人，与业务写入同事务追加一行。 */
export interface OperationContext {
  readonly actor: { readonly actorId: string; readonly actorName: string };
  readonly requestId: string;
}

const PARTNER_WHITELIST: readonly string[] = ['name', 'status', 'note'];
const PARTNER_SENSITIVE: readonly string[] = [
  'contactName', 'phone', 'email', 'address', 'taxId',
  'payeeAccountNo', 'payeeBankName', 'payeeBankCode',
  'salespersonUserId', 'buyerUserId',
];
const CONTACT_WHITELIST: readonly string[] = ['title', 'isPrimary'];
const CONTACT_SENSITIVE: readonly string[] = ['name', 'phone', 'email'];
const ADDRESS_WHITELIST: readonly string[] = ['isDefault', 'status'];
const ADDRESS_SENSITIVE: readonly string[] = ['address'];

function changesOf(
  before: Record<string, unknown>,
  values: Record<string, unknown>,
): { field: string; before?: unknown; after?: unknown }[] {
  return Object.entries(values)
    .filter(([field]) => field !== 'updatedAt')
    .map(([field, after]) => ({
      field,
      ...(before[field] === undefined ? {} : { before: before[field] }),
      after,
    }));
}

async function logOperation(
  knex: Knex,
  op: OperationContext | undefined,
  input: Omit<OperationLogInput, 'requestId' | 'whitelist' | 'sensitiveFields'>,
  whitelist: readonly string[],
  sensitiveFields: readonly string[],
): Promise<void> {
  if (op === undefined) return;
  await recordOperation(knex, op.actor, {
    ...input,
    requestId: op.requestId,
    whitelist,
    sensitiveFields,
  });
}

/** 双向单位的联系人两份档案各一份：按内容去重，旧页面看到的仍是一条。 */
function dedupeContacts(rows: readonly ContactRow[]): ContactRow[] {
  const seen = new Set<string>();
  const kept: ContactRow[] = [];
  for (const row of rows) {
    const key = JSON.stringify([
      row.name, row.title ?? null, row.phone ?? null, row.email ?? null, Boolean(row.isPrimary),
    ]);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(row);
  }
  return kept.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

/** 联系人复制/镜像时判断「还是同一条」的依据：改之前的内容完全一致。 */
const contactKey = (row: {
  readonly name: string;
  readonly title: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly isPrimary: boolean;
}): string =>
  JSON.stringify([row.name, row.title ?? null, row.phone ?? null, row.email ?? null, Boolean(row.isPrimary)]);

/** 一个 id 的客户档案、供应商档案与它们挂的实体；三者缺实体就当作不存在。 */
async function loadComposite(
  id: string,
  findCustomer: () => Promise<CustomerRow | undefined>,
  findSupplier: () => Promise<SupplierRow | undefined>,
  findEntity: (entityId: string) => Promise<EntityRow | undefined>,
): Promise<CompositeRow | undefined> {
  const [customer, supplier] = await Promise.all([findCustomer(), findSupplier()]);
  if (customer === undefined && supplier === undefined) return undefined;
  const entityId = customer?.entityId ?? supplier?.entityId;
  if (entityId === undefined) return undefined;
  const entity = await findEntity(entityId);
  if (entity === undefined) return undefined;
  return {
    id,
    entity,
    ...(customer === undefined ? {} : { customer }),
    ...(supplier === undefined ? {} : { supplier }),
  };
}

export class DatabasePartnerReader implements PartnerReader {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly employees: EmployeeService,
  ) {}

  private async namesOf(userIds: readonly string[]): Promise<Map<string, string | null>> {
    const wanted = [...new Set(userIds)].filter((id) => id !== '');
    if (wanted.length === 0) {
      return new Map();
    }
    // 只取在职员工选项：这里只回账号标识与姓名，邮箱、工号、部门根本不查。
    const options = await this.employees.activePersonOptions(wanted);
    return new Map(options.map((option) => [option.userId, option.name] as const));
  }

  private async readAll(): Promise<readonly CompositeRow[]> {
    const [customers, suppliers, entities] = await Promise.all([
      this.database.repository<CustomerRow>('customers').findMany(),
      this.database.repository<SupplierRow>('suppliers').findMany(),
      this.database.repository<EntityRow>('businessEntities').findMany(),
    ]);
    const entityById = new Map(entities.map((row) => [row.id, row] as const));
    const byId = new Map<string, { customer?: CustomerRow; supplier?: SupplierRow }>();
    for (const row of customers) byId.set(row.id, { customer: row });
    for (const row of suppliers) {
      const current = byId.get(row.id);
      if (current === undefined) byId.set(row.id, { supplier: row });
      else current.supplier = row;
    }
    const rows: CompositeRow[] = [];
    for (const [id, pair] of byId) {
      const entityId = pair.customer?.entityId ?? pair.supplier?.entityId;
      const entity = entityId === undefined ? undefined : entityById.get(entityId);
      if (entity === undefined) continue;
      rows.push({ id, entity, ...pair });
    }
    return rows;
  }

  private async contactNames(): Promise<Map<string, string>> {
    const contacts = await this.database.repository<ContactRow>('contacts').findMany();
    return new Map(contacts.map((row) => [row.id, row.name] as const));
  }

  public async list(
    query: PartnerListQuery,
    sides: readonly PartnerSide[] = ALL_SIDES,
  ): Promise<{
    readonly items: readonly PartnerView[];
    readonly total: number;
  }> {
    let rows = [...(await this.readAll())];
    if (query.kind === 'customer') {
      rows = rows.filter((row) => row.customer !== undefined);
    } else if (query.kind === 'supplier') {
      rows = rows.filter((row) => row.supplier !== undefined);
    }
    const displayOf = (row: CompositeRow): CustomerRow | SupplierRow | undefined =>
      displayedOf(row, sides);
    if (query.status !== undefined) {
      rows = rows.filter((row) => displayOf(row)?.status === query.status);
    }
    if (query.q !== undefined && query.q !== '') {
      const term = query.q.toLowerCase();
      rows = rows.filter(
        (row) =>
          row.entity.name.toLowerCase().includes(term) ||
          (displayOf(row)?.code ?? '').toLowerCase().includes(term),
      );
    }
    for (const key of [
      'customerGroupCode',
      'supplierGroupCode',
      'salespersonUserId',
      'buyerUserId',
    ] as const) {
      if (query[key] !== undefined) {
        rows = rows.filter((row) => {
          const value = key === 'customerGroupCode' || key === 'salespersonUserId'
            ? row.customer?.[key]
            : row.supplier?.[key];
          return value === query[key];
        });
      }
    }
    rows.sort((left, right) => {
      const a = displayOf(left)?.code ?? '';
      const b = displayOf(right)?.code ?? '';
      return a < b ? -1 : a > b ? 1 : 0;
    });
    const start = (query.page - 1) * query.pageSize;
    const page = rows.slice(start, start + query.pageSize);
    const names = await this.namesOf([
      ...page.map((row) => row.customer?.salespersonUserId ?? ''),
      ...page.map((row) => row.supplier?.buyerUserId ?? ''),
    ]);
    const contactNames = await this.contactNames();
    return {
      items: page.map((row) =>
        project(
          view(
            row,
            sides,
            (() => {
              const id = primaryContactIdOf(row);
              return id === null ? null : contactNames.get(id) ?? null;
            })(),
          ),
          sides,
          names,
        ),
      ),
      total: rows.length,
    };
  }

  /**
   * 搜索下拉的窄读（#471）：只回 id / code / name，只给在用的单位。
   * 拆表后编码在档案上、名称在实体上；kind 与调用者持哪一侧共同决定回哪条档案的编码。
   */
  public async options(
    query: PartnerOptionsQuery,
    sides: readonly PartnerSide[] = ALL_SIDES,
  ): Promise<{
    readonly items: readonly PartnerOption[];
    readonly total: number;
  }> {
    const displayOf = (row: CompositeRow): CustomerRow | SupplierRow | undefined =>
      displayedOf(row, sides);
    let rows = (await this.readAll()).filter(
      (row) => (displayOf(row)?.status ?? 'active') === 'active',
    );
    if (query.kind === 'customer') {
      rows = rows.filter((row) => row.customer !== undefined);
    } else if (query.kind === 'supplier') {
      rows = rows.filter((row) => row.supplier !== undefined);
    }
    if (query.q !== undefined && query.q !== '') {
      const term = query.q.toLowerCase();
      rows = rows.filter(
        (row) =>
          row.entity.name.toLowerCase().includes(term) ||
          (displayOf(row)?.code ?? '').toLowerCase().includes(term),
      );
    }
    rows.sort((left, right) => {
      const a = displayOf(left)?.code ?? '';
      const b = displayOf(right)?.code ?? '';
      return a < b ? -1 : a > b ? 1 : 0;
    });
    const start = (query.page - 1) * query.pageSize;
    return {
      items: rows.slice(start, start + query.pageSize).map((row) => ({
        id: row.id,
        code: displayOf(row)?.code ?? '',
        name: row.entity.name,
      })),
      total: rows.length,
    };
  }

  public async detail(
    id: string,
    sides: readonly PartnerSide[] = ALL_SIDES,
  ): Promise<PartnerDetailView | undefined> {
    const row = await loadComposite(
      id,
      async () => await this.database.repository<CustomerRow>('customers').findOne({ filter: { id } }),
      async () => await this.database.repository<SupplierRow>('suppliers').findOne({ filter: { id } }),
      async (entityId) => await this.database
        .repository<EntityRow>('businessEntities').findOne({ filter: { id: entityId } }),
    );
    if (row === undefined) {
      return undefined;
    }
    const rawContacts = await this.database
      .repository<ContactRow>('contacts')
      .findMany({ filter: { ownerId: id } });
    const contacts = dedupeContacts(
      rawContacts.filter((contact) => contact.ownerId === id),
    );
    const rawAddresses = row.customer === undefined
      ? []
      : await this.database
          .repository<CustomerAddressRow>('customerAddresses')
          .findMany({ filter: { customerId: id } });
    // 默认地址在前，其余按 id 升序；停用的地址照旧回，不在这里过滤。
    const addresses = [...rawAddresses].sort((left, right) => {
      if (left.isDefault !== right.isDefault) {
        return left.isDefault ? -1 : 1;
      }
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    });
    const names = await this.namesOf([
      row.customer?.salespersonUserId ?? '',
      row.supplier?.buyerUserId ?? '',
    ]);
    const primaryId = primaryContactIdOf(row);
    const primary = primaryId === null
      ? undefined
      : contacts.find((contact) => contact.id === primaryId) ??
        (await this.database
          .repository<ContactRow>('contacts')
          .findOne({ filter: { id: primaryId } }));
    const result: PartnerDetailView = {
      ...project(view(row, sides, primary?.name ?? null), sides, names),
      contacts: contacts.map(viewContact),
    };
    // 交货地址是客户侧数据：是客户且持客户侧就一直给这个键，没有地址时是空数组，
    // 页面才有「新增交货地址」的入口；采购侧照旧没有这个键（反向断言不变）。
    if (row.customer !== undefined && sides.includes('customers')) {
      return { ...result, addresses: addresses.map(viewAddress) };
    }
    return result;
  }
}

export class DatabasePartnerMutations implements PartnerMutations {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly codes: CodeService,
    private readonly employees: EmployeeService,
  ) {}

  private async namesOf(userIds: readonly string[]): Promise<Map<string, string | null>> {
    const wanted = [...new Set(userIds)].filter((id) => id !== '');
    if (wanted.length === 0) {
      return new Map();
    }
    const options = await this.employees.activePersonOptions(wanted);
    return new Map(options.map((option) => [option.userId, option.name] as const));
  }

  /** 分组码必须在该字典类型里在用；复用了 R-072 的共享校验，不复制逻辑。 */
  private async assertDict(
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

  /** 人员列只收在职员工；姓名在 reader 里从同一口径的选项取，不回其它人员列。 */
  private async assertPerson(userId: string): Promise<void> {
    if (!(await this.employees.isActive(userId))) {
      return fail('person-invalid', userId);
    }
  }

  private async inTransaction<T>(
    transaction: DatabaseConnection | undefined,
    work: (tx: DatabaseConnection) => Promise<T>,
  ): Promise<T> {
    if (transaction !== undefined) return await work(transaction);
    return await this.database.transaction(work);
  }

  private async knex(tx?: DatabaseConnection): Promise<Knex> {
    return await (tx ?? this.database.connection()).client<Knex>();
  }

  private async load(tx: DatabaseConnection, id: string): Promise<CompositeRow | undefined> {
    return await loadComposite(
      id,
      async () => await tx.repository<CustomerRow>('customers').findOne({ filter: { id } }),
      async () => await tx.repository<SupplierRow>('suppliers').findOne({ filter: { id } }),
      async (entityId) => await tx.repository<EntityRow>('businessEntities').findOne({
        filter: { id: entityId },
      }),
    );
  }

  /**
   * 自动挂接已有实体：税号都有且相同，或都没有税号时名称完全相同。
   * 与迁移的实体合并规则同一套；只挂接、不覆盖已有实体的信息。
   */
  private async findEntity(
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

  /** 详情 / 写后回显共用：拼出旧形状并按侧裁列。 */
  private async render(
    tx: DatabaseConnection,
    id: string,
    sides: readonly PartnerSide[],
    contactName?: string | null,
  ): Promise<PartnerView> {
    const row = await this.load(tx, id);
    if (row === undefined) return fail('partner-not-found', id);
    let name = contactName;
    if (name === undefined) {
      const primaryId = primaryContactIdOf(row);
      name = primaryId === null
        ? null
        : (await tx.repository<ContactRow>('contacts').findOne({ filter: { id: primaryId } }))?.name ?? null;
    }
    const names = await this.namesOf([
      row.customer?.salespersonUserId ?? '',
      row.supplier?.buyerUserId ?? '',
    ]);
    return project(view(row, sides, name), sides, names);
  }

  public async create(
    input: CreatePartnerInput,
    sides: readonly PartnerSide[],
    actorId?: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<PartnerView> {
    return await this.inTransaction(transaction, async (tx) => {
      if (!input.isCustomer && !input.isSupplier) {
        return fail('kind-required');
      }
      const name = input.name.trim();
      if (name.length < 1) {
        return fail('invalid-name');
      }
      const customerSide = input.isCustomer && sides.includes('customers');
      const supplierSide = input.isSupplier && sides.includes('suppliers');
      const customerGroup =
        customerSide && input.customerGroupCode != null ? input.customerGroupCode : null;
      const supplierGroup =
        supplierSide && input.supplierGroupCode != null ? input.supplierGroupCode : null;
      const salesperson =
        customerSide && input.salespersonUserId != null ? input.salespersonUserId : null;
      const buyer =
        supplierSide && input.buyerUserId != null ? input.buyerUserId : null;
      if (customerGroup !== null) {
        await this.assertDict(tx, 'customer_group', customerGroup);
      }
      if (supplierGroup !== null) {
        await this.assertDict(tx, 'supplier_group', supplierGroup);
      }
      if (salesperson !== null) {
        await this.assertPerson(salesperson);
      }
      if (buyer !== null) {
        await this.assertPerson(buyer);
      }
      const taxId = text(input.taxId);
      const now = new Date();
      const id = randomId();
      const existing = await this.findEntity(tx, name, taxId);
      let entityId: string;
      if (existing === undefined) {
        entityId = randomId();
        await tx.repository<EntityRow>('businessEntities').createOne({
          values: {
            id: entityId,
            name,
            entityType: 'company',
            unifiedCreditCode: taxId,
            registeredAddress: input.address ?? null,
            phone: input.phone ?? null,
            email: input.email ?? null,
            createdAt: now,
            updatedAt: now,
          },
        });
      } else {
        entityId = existing.id;
      }
      const customerCode = input.isCustomer
        ? await this.codes.nextCode(tx, CODE_PREFIXES.customer)
        : undefined;
      const supplierCode = input.isSupplier
        ? await this.codes.nextCode(tx, CODE_PREFIXES.supplier)
        : undefined;
      try {
        if (input.isCustomer) {
          await tx.repository<CustomerRow>('customers').createOne({
            values: {
              id,
              entityId,
              code: customerCode!,
              customerGroupCode: customerGroup,
              salespersonUserId: salesperson,
              note: input.note ?? null,
              primaryContactId: null,
              createdById: actorId ?? null,
              createdAt: now,
              updatedAt: now,
            },
          });
        }
        if (input.isSupplier) {
          await tx.repository<SupplierRow>('suppliers').createOne({
            values: {
              id,
              entityId,
              code: supplierCode!,
              supplierGroupCode: supplierGroup,
              buyerUserId: buyer,
              payeeAccountNo: supplierSide ? (input.payeeAccountNo ?? null) : null,
              payeeBankName: supplierSide ? (input.payeeBankName ?? null) : null,
              payeeBankCode: supplierSide ? (input.payeeBankCode ?? null) : null,
              note: input.note ?? null,
              status: 'active',
              primaryContactId: null,
              createdById: actorId ?? null,
              createdAt: now,
              updatedAt: now,
            },
          });
        }
      } catch (error) {
        if (isUniqueConstraintViolation(error)) {
          return fail('code-taken');
        }
        throw error;
      }
      // contactName 没有独立列：落成主联系人，列表上的「联系人」不改样。
      const contactName = text(input.contactName);
      if (contactName !== null) {
        for (const side of this.ownerTypes(input.isCustomer, input.isSupplier)) {
          const contactId = randomId();
          await tx.repository<ContactRow>('contacts').createOne({
            values: {
              id: contactId,
              ownerType: CONTACT_OWNER[side],
              ownerId: id,
              name: contactName,
              title: null,
              phone: null,
              email: null,
              isPrimary: true,
              createdAt: now,
              updatedAt: now,
            },
          });
          await this.archiveRepository(tx, side).updateOne({
            filter: { id },
            values: { primaryContactId: contactId, updatedAt: now },
          });
        }
      }
      await logOperation(
        await this.knex(tx), op,
        { docType: 'partners', docId: id, action: 'create', changeSummary: { changed: [
          { field: 'name', after: name },
          { field: 'isCustomer', after: input.isCustomer },
          { field: 'isSupplier', after: input.isSupplier },
          { field: 'status', after: 'active' },
          ...(['contactName', 'phone', 'email', 'address', 'taxId', 'note'] as const)
            .filter((field) => input[field] !== undefined)
            .map((field) => ({ field, after: input[field] })),
        ] } },
        PARTNER_WHITELIST, PARTNER_SENSITIVE,
      );
      return await this.render(tx, id, sides, contactName);
    });
  }

  private ownerTypes(
    isCustomer: boolean,
    isSupplier: boolean,
  ): readonly PartnerKindResource[] {
    return [
      ...(isCustomer ? (['customers'] as const) : []),
      ...(isSupplier ? (['suppliers'] as const) : []),
    ];
  }

  /**
   * 两张档案表同形不同名；写主联系人等共用列时走这个窄接口，
   * 避免把两个 Repository 的泛型签名并成不可调用的联合。
   */
  private archiveRepository(
    tx: DatabaseConnection,
    side: PartnerKindResource,
  ): {
    updateOne(options: {
      filter: Record<string, unknown>;
      values: Record<string, unknown>;
    }): Promise<{ record: unknown }>;
  } {
    return side === 'customers'
      ? tx.repository<CustomerRow>('customers')
      : tx.repository<SupplierRow>('suppliers');
  }

  private async setArchivePrimary(
    tx: DatabaseConnection,
    ownerId: string,
    side: PartnerKindResource,
    primaryContactId: string | null,
    now: Date,
  ): Promise<void> {
    await this.archiveRepository(tx, side).updateOne({
      filter: { id: ownerId },
      values: { primaryContactId, updatedAt: now },
    });
  }

  /**
   * 联系人：把某一栏设成给定值。null 表示清空主联系人（旧的主联系人行同时置假）。
   * 非空时先按名字找这张档案下已有的联系人：命中就选它，只有对不上任何一条才新建。
   * 结束时该档案至多一条 isPrimary，且 primaryContactId 指向它。
   */
  private async syncPrimaryContact(
    tx: DatabaseConnection,
    row: CompositeRow,
    side: PartnerKindResource,
    name: string | null,
    now: Date,
  ): Promise<void> {
    const ownerType = CONTACT_OWNER[side];
    const archive = side === 'customers' ? row.customer : row.supplier;
    if (archive === undefined) return;
    const own = (await tx.repository<ContactRow>('contacts').findMany({
      filter: { ownerId: row.id },
    })).filter((contact) => contact.ownerType === ownerType);
    if (name === null) {
      for (const contact of own) {
        if (contact.isPrimary) {
          await tx.repository<ContactRow>('contacts').updateOne({
            filter: { id: contact.id },
            values: { isPrimary: false, updatedAt: now },
          });
        }
      }
      await this.setArchivePrimary(tx, row.id, side, null, now);
      return;
    }
    let target = own.find((contact) => contact.name === name);
    if (target === undefined) {
      const contactId = randomId();
      await tx.repository<ContactRow>('contacts').createOne({
        values: {
          id: contactId,
          ownerType,
          ownerId: row.id,
          name,
          title: null,
          phone: null,
          email: null,
          isPrimary: true,
          createdAt: now,
          updatedAt: now,
        },
      });
      target = {
        id: contactId,
        ownerType,
        ownerId: row.id,
        name,
        title: null,
        phone: null,
        email: null,
        isPrimary: true,
        createdAt: now,
        updatedAt: now,
      };
      own.push(target);
    }
    for (const contact of own) {
      const shouldBePrimary = contact.id === target.id;
      if (contact.isPrimary !== shouldBePrimary) {
        await tx.repository<ContactRow>('contacts').updateOne({
          filter: { id: contact.id },
          values: { isPrimary: shouldBePrimary, updatedAt: now },
        });
      }
    }
    await this.setArchivePrimary(tx, row.id, side, target.id, now);
  }

  public async update(
    id: string,
    input: UpdatePartnerInput,
    sides: readonly PartnerSide[],
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<PartnerView> {
    const work = async (tx: DatabaseConnection): Promise<PartnerView> => {
      const row = await this.load(tx, id);
      if (row === undefined) {
        return fail('partner-not-found');
      }
      const raw = input as unknown as Record<string, unknown>;
      if (Object.keys(raw).length === 0) {
        return fail('invalid-update');
      }
      const customerSide = row.customer !== undefined && sides.includes('customers');
      const supplierSide = row.supplier !== undefined && sides.includes('suppliers');
      const now = new Date();
      // 操作记录的改前值：contactName 对应的是当前主联系人，不是写死的 null。
      const currentPrimaryId = primaryContactIdOf(row);
      const currentPrimaryName = currentPrimaryId === null
        ? null
        : (await tx.repository<ContactRow>('contacts').findOne({
          filter: { id: currentPrimaryId },
        }))?.name ?? null;
      const before: Record<string, unknown> = {
        name: row.entity.name,
        status: displayedOf(row, sides)?.status ?? 'active',
        contactName: currentPrimaryName,
        phone: row.entity.phone,
        email: row.entity.email,
        address: row.entity.registeredAddress,
        taxId: row.entity.unifiedCreditCode,
        note: displayedOf(row, sides)?.note ?? null,
        customerGroupCode: row.customer?.customerGroupCode ?? null,
        supplierGroupCode: row.supplier?.supplierGroupCode ?? null,
        salespersonUserId: row.customer?.salespersonUserId ?? null,
        buyerUserId: row.supplier?.buyerUserId ?? null,
        payeeAccountNo: row.supplier?.payeeAccountNo ?? null,
        payeeBankName: row.supplier?.payeeBankName ?? null,
        payeeBankCode: row.supplier?.payeeBankCode ?? null,
      };
      const valuesForLog: Record<string, unknown> = {};

      const entityValues: Record<string, unknown> = {};
      if (hasOwn(raw, 'name')) {
        const name = String(raw.name).trim();
        if (name.length < 1) return fail('invalid-name');
        entityValues.name = name;
        valuesForLog.name = name;
      }
      if (hasOwn(raw, 'taxId')) {
        entityValues.unifiedCreditCode = text(raw.taxId as string | null);
        valuesForLog.taxId = entityValues.unifiedCreditCode;
      }
      if (hasOwn(raw, 'address')) {
        entityValues.registeredAddress = raw.address;
        valuesForLog.address = raw.address;
      }
      if (hasOwn(raw, 'phone')) {
        entityValues.phone = raw.phone;
        valuesForLog.phone = raw.phone;
      }
      if (hasOwn(raw, 'email')) {
        entityValues.email = raw.email;
        valuesForLog.email = raw.email;
      }

      const archiveValues: Record<string, unknown> = {};
      if (hasOwn(raw, 'status')) {
        archiveValues.status = raw.status;
        valuesForLog.status = raw.status;
      }
      if (hasOwn(raw, 'note')) {
        archiveValues.note = raw.note;
        valuesForLog.note = raw.note;
      }
      // 另一侧或本单位不是那一侧的键一律剥掉；只有一个空 PATCH 才报 invalid-update。
      const extras: Record<string, unknown> = {};
      for (const [key, allowed] of [
        ['customerGroupCode', customerSide],
        ['salespersonUserId', customerSide],
        ['supplierGroupCode', supplierSide],
        ['buyerUserId', supplierSide],
        ['payeeAccountNo', supplierSide],
        ['payeeBankName', supplierSide],
        ['payeeBankCode', supplierSide],
      ] as const) {
        if (allowed && hasOwn(raw, key)) {
          extras[key] = raw[key];
          valuesForLog[key] = raw[key];
        }
      }
      if (extras.customerGroupCode != null) {
        await this.assertDict(tx, 'customer_group', extras.customerGroupCode as string);
      }
      if (extras.supplierGroupCode != null) {
        await this.assertDict(tx, 'supplier_group', extras.supplierGroupCode as string);
      }
      if (extras.salespersonUserId != null) {
        await this.assertPerson(extras.salespersonUserId as string);
      }
      if (extras.buyerUserId != null) {
        await this.assertPerson(extras.buyerUserId as string);
      }
      const contactKeyGiven = hasOwn(raw, 'contactName');
      const contactName = contactKeyGiven
        ? text(raw.contactName as string | null)
        : undefined;
      if (contactKeyGiven) {
        valuesForLog.contactName = contactName;
      }
      const archiveSpecific = Object.keys(extras).length > 0;
      if (
        Object.keys(entityValues).length === 0 &&
        Object.keys(archiveValues).length === 0 &&
        !archiveSpecific &&
        !contactKeyGiven
      ) {
        // 带进来的全是另一侧的键：值不变、不报错、响应也不回那个键。
        return await this.render(tx, id, sides);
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
      const touchedArchives: PartnerKindResource[] = [];
      const sharedValues: Record<string, unknown> = { ...archiveValues };
      // 备注在旧接口上是单位级的一列：两栏同时写。客户没有状态列，status 只写供应商档案。
      if (Object.keys(archiveValues).length > 0) {
        if (row.customer !== undefined) touchedArchives.push('customers');
        if (row.supplier !== undefined) touchedArchives.push('suppliers');
      }
      if (customerSide && archiveSpecific) {
        if (!touchedArchives.includes('customers')) touchedArchives.push('customers');
      }
      if (supplierSide && archiveSpecific) {
        if (!touchedArchives.includes('suppliers')) touchedArchives.push('suppliers');
      }
      for (const side of touchedArchives) {
        const values: Record<string, unknown> = { ...sharedValues, updatedAt: now };
        if (side === 'customers') delete values.status;
        if (side === 'customers' && customerSide) {
          for (const key of ['customerGroupCode', 'salespersonUserId'] as const) {
            if (hasOwn(extras, key)) values[key] = extras[key];
          }
        }
        if (side === 'suppliers' && supplierSide) {
          for (const key of [
            'supplierGroupCode', 'buyerUserId',
            'payeeAccountNo', 'payeeBankName', 'payeeBankCode',
          ] as const) {
            if (hasOwn(extras, key)) values[key] = extras[key];
          }
        }
        await this.archiveRepository(tx, side).updateOne({ filter: { id }, values });
      }
      if (contactKeyGiven) {
        for (const side of this.ownerTypes(
          row.customer !== undefined,
          row.supplier !== undefined,
        )) {
          await this.syncPrimaryContact(tx, row, side, contactName ?? null, now);
        }
        await this.touchArchives(tx, row, now);
      }
      await logOperation(
        await this.knex(tx), op,
        { docType: 'partners', docId: id, action: 'update',
          changeSummary: { changed: changesOf(before, valuesForLog) } },
        PARTNER_WHITELIST, PARTNER_SENSITIVE,
      );
      return await this.render(tx, id, sides);
    };
    return await this.inTransaction(transaction, work);
  }

  private async touchArchives(
    tx: DatabaseConnection,
    row: CompositeRow,
    now: Date,
  ): Promise<void> {
    if (row.customer !== undefined) {
      await this.archiveRepository(tx, 'customers').updateOne({
        filter: { id: row.id },
        values: { updatedAt: now },
      });
    }
    if (row.supplier !== undefined) {
      await this.archiveRepository(tx, 'suppliers').updateOne({
        filter: { id: row.id },
        values: { updatedAt: now },
      });
    }
  }

  public async createContact(
    partnerId: string,
    input: CreateContactInput,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<ContactRecord> {
    return await this.inTransaction(transaction, async (tx) => {
      const partner = await this.requireActive(tx, partnerId);
      const sides = this.ownerTypes(
        partner.customer !== undefined,
        partner.supplier !== undefined,
      );
      const now = new Date();
      const byType = new Map<PartnerKindResource, string>();
      for (const side of sides) {
        if (input.isPrimary === true) {
          await this.clearPrimary(tx, partnerId, side);
        }
        const contactId = randomId();
        byType.set(side, contactId);
        await tx.repository<ContactRow>('contacts').createOne({
          values: {
            id: contactId,
            ownerType: CONTACT_OWNER[side],
            ownerId: partnerId,
            name: input.name.trim(),
            title: input.title ?? null,
            phone: input.phone ?? null,
            email: input.email ?? null,
            isPrimary: input.isPrimary ?? false,
            createdAt: now,
            updatedAt: now,
          },
        });
        if (input.isPrimary === true) {
          await this.setArchivePrimary(tx, partnerId, side, contactId, now);
        }
      }
      const displayType: PartnerKindResource =
        partner.customer !== undefined ? 'customers' : 'suppliers';
      const display = await tx.repository<ContactRow>('contacts').findOne({
        filter: { id: byType.get(displayType)! },
      });
      await logOperation(
        await this.knex(tx), op,
        { docType: 'partners', docId: partnerId, action: 'add_contact', changeSummary: { changed: [
          { field: 'name', after: input.name.trim() },
          { field: 'title', after: input.title ?? null },
          { field: 'phone', after: input.phone ?? null },
          { field: 'email', after: input.email ?? null },
          { field: 'isPrimary', after: input.isPrimary ?? false },
        ] } },
        CONTACT_WHITELIST, CONTACT_SENSITIVE,
      );
      return viewContact(display!);
    });
  }

  public async updateContact(
    partnerId: string,
    contactId: string,
    input: UpdateContactInput,
    op?: OperationContext,
  ): Promise<ContactRecord> {
    return await this.database.transaction(async (tx) => {
      await this.requireActive(tx, partnerId);
      const all = await tx.repository<ContactRow>('contacts').findMany({
        filter: { ownerId: partnerId },
      });
      const contact = all.find((row) => row.id === contactId);
      if (contact === undefined) {
        return fail('contact-not-found');
      }
      const values: Record<string, unknown> = {};
      for (const key of ['name', 'title', 'phone', 'email', 'isPrimary'] as const) {
        if (hasOwn(input, key)) {
          values[key] = (input as unknown as Record<string, unknown>)[key];
        }
      }
      if (Object.keys(values).length === 0) {
        return fail('invalid-update');
      }
      const now = new Date();
      // 双向单位的两份档案各有一条内容相同的联系人：改一条时把另一条同步改掉。
      const siblings = all.filter((row) =>
        row.id !== contactId && contactKey(row) === contactKey(contact));
      for (const side of new Set([
        CONTACT_SIDE[contact.ownerType],
        ...siblings.map((row) => CONTACT_SIDE[row.ownerType]),
      ])) {
        if (values.isPrimary === true) {
          await this.clearPrimary(tx, partnerId, side);
        }
      }
      let updatedRecord = contact;
      for (const row of [contact, ...siblings]) {
        const { record } = await tx.repository<ContactRow>('contacts').updateOne({
          filter: { id: row.id },
          values: { ...values, updatedAt: now },
        });
        if (row.id === contact.id) updatedRecord = record;
        if (values.isPrimary === true) {
          await this.setArchivePrimary(
            tx,
            partnerId,
            CONTACT_SIDE[row.ownerType],
            row.id,
            now,
          );
        } else if (values.isPrimary === false && row.isPrimary) {
          await this.setArchivePrimary(
            tx,
            partnerId,
            CONTACT_SIDE[row.ownerType],
            null,
            now,
          );
        }
      }
      await logOperation(
        await this.knex(tx), op,
        { docType: 'partners', docId: partnerId, action: 'update_contact',
          changeSummary: { changed: changesOf(
            contact as unknown as Record<string, unknown>,
            values,
          ) } },
        CONTACT_WHITELIST, CONTACT_SENSITIVE,
      );
      return viewContact(updatedRecord);
    });
  }

  public async createAddress(
    partnerId: string,
    input: CreateAddressInput,
    op?: OperationContext,
  ): Promise<AddressRecord> {
    return await this.database.transaction(async (tx) => {
      const partner = await this.requireActive(tx, partnerId);
      if (partner.customer === undefined) {
        return fail('partner-not-found', partnerId);
      }
      if (input.isDefault === true) {
        await this.clearAddressDefault(tx, partnerId);
      }
      const now = new Date();
      const { record } = await tx
        .repository<CustomerAddressRow>('customerAddresses')
        .createOne({
          values: {
            id: randomId(),
            customerId: partnerId,
            address: input.address.trim(),
            isDefault: input.isDefault ?? false,
            status: 'active',
            createdAt: now,
            updatedAt: now,
          },
        });
      await logOperation(
        await this.knex(tx), op,
        { docType: 'partners', docId: partnerId, action: 'add_address', changeSummary: { changed: [
          { field: 'address', after: input.address.trim() },
          { field: 'isDefault', after: input.isDefault ?? false },
          { field: 'status', after: 'active' },
        ] } },
        ADDRESS_WHITELIST, ADDRESS_SENSITIVE,
      );
      return viewAddress(record);
    });
  }

  public async updateAddress(
    partnerId: string,
    addressId: string,
    input: UpdateAddressInput,
    op?: OperationContext,
  ): Promise<AddressRecord> {
    return await this.database.transaction(async (tx) => {
      const partner = await this.requireActive(tx, partnerId);
      if (partner.customer === undefined) {
        return fail('partner-not-found', partnerId);
      }
      const address = await tx
        .repository<CustomerAddressRow>('customerAddresses')
        .findOne({ filter: { id: addressId, customerId: partnerId } });
      if (address === undefined) {
        return fail('address-not-found', addressId);
      }
      if (input.isDefault === true) {
        await this.clearAddressDefault(tx, partnerId, addressId);
      }
      const values: Record<string, unknown> = {};
      for (const key of ['address', 'isDefault', 'status'] as const) {
        if (hasOwn(input, key)) {
          values[key] = (input as unknown as Record<string, unknown>)[key];
        }
      }
      if (Object.keys(values).length === 0) {
        return fail('invalid-update');
      }
      values.updatedAt = new Date();
      const { record } = await tx
        .repository<CustomerAddressRow>('customerAddresses')
        .updateOne({ filter: { id: addressId, customerId: partnerId }, values });
      await logOperation(
        await this.knex(tx), op,
        { docType: 'partners', docId: partnerId, action: 'update_address',
          changeSummary: { changed: changesOf(
            address as unknown as Record<string, unknown>,
            values,
          ) } },
        ADDRESS_WHITELIST, ADDRESS_SENSITIVE,
      );
      return viewAddress(record);
    });
  }

  private async requireActive(
    tx: DatabaseConnection,
    id: string,
  ): Promise<CompositeRow> {
    const row = await this.load(tx, id);
    if (row === undefined) {
      return fail('partner-not-found');
    }
    if ((displayedOf(row, ALL_SIDES)?.status ?? 'active') !== 'active') {
      return fail('partner-inactive');
    }
    return row;
  }

  /** 新设主联系人时清掉同档案其它主联系人；不碰正在改的那一条。 */
  private async clearPrimary(
    tx: DatabaseConnection,
    partnerId: string,
    side: PartnerKindResource,
    exceptId?: string,
  ): Promise<void> {
    const rows = await tx.repository<ContactRow>('contacts').findMany({
      filter: { ownerId: partnerId, isPrimary: true },
    });
    for (const row of rows) {
      if (row.id === exceptId || row.ownerType !== CONTACT_OWNER[side]) continue;
      await tx.repository<ContactRow>('contacts').updateOne({
        filter: { id: row.id },
        values: { isPrimary: false },
      });
    }
  }

  /** 新设默认交货地址时清掉同客户其它默认；不碰正在改的那一条。 */
  private async clearAddressDefault(
    tx: DatabaseConnection,
    partnerId: string,
    exceptId?: string,
  ): Promise<void> {
    const rows = await tx
      .repository<CustomerAddressRow>('customerAddresses')
      .findMany({ filter: { customerId: partnerId, isDefault: true } });
    for (const row of rows) {
      if (row.id === exceptId) continue;
      await tx
        .repository<CustomerAddressRow>('customerAddresses')
        .updateOne({ filter: { id: row.id }, values: { isDefault: false } });
    }
  }
}

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

/** 随机标识：主键不是编码，编码由发号器给。 */
const randomId = (): string => randomUUID();

export const partnerReaderToken: ServiceToken<PartnerReader> =
  createServiceToken<PartnerReader>('app/partner-reader');
export const partnerMutationsToken: ServiceToken<PartnerMutations> =
  createServiceToken<PartnerMutations>('app/partner-mutations');

export default class PartnersProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.partners';

  public override register(): void {
    this.app.container.singleton(partnerReaderToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      const employees = this.app.container.resolve(employeeServiceToken);
      return new DatabasePartnerReader(database, employees);
    });
    this.app.container.singleton(partnerMutationsToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      const codes = this.app.container.resolve(codeServiceToken);
      const employees = this.app.container.resolve(employeeServiceToken);
      return new DatabasePartnerMutations(database, codes, employees);
    });
  }
}
