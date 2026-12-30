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
import { dateOnly } from '../helpers/date-only.js';

/**
 * R-072 业务字典的读服务与写服务，以及给别的模块共用的 `assertActiveCodes`。
 *
 * 一张表装九种类型：name/sort/status 人人有，rate 只归 tax_rate，
 * startDate/endDate/description 只归 project。适用性在服务端校验（设计第 35 行），
 * 不写进数据库约束。单据存码引用，这里只管字典本身，不碰单据。
 */

export const BIZ_DICT_TYPES = [
  'project',
  'settlement',
  'supplier_group',
  'customer_group',
  'income_type',
  'expense_type',
  'invoice_type',
  'tax_rate',
  'fund_account',
  'bom_group',
  'customer_source',
  'company_scale',
  'customer_tag',
  'social_media_type',
  'decision_role',
  'contact_method',
  'drawing_type',
  'document_type',
  'payment_method',
  'purchase_payer',
  'sales_party',
  'reimbursement_type',
  'trade_type',
  'customer_level',
  'follow_up_status',
  'delivery_address',
  // R-070 第三批复刻：质检项与质检清单只建字典结构，不录初始值。
  'quality_item',
  'quality_checklist',
  // RS-SET-017（R-072 复刻补齐第三批）：订单选项的印章、报价方式、物流公司、
  // 交货方式、交易条款五类，只建结构不录值（R071-04）；「销售流程」不是字典，
  // 由字典页的占位页签指向 R-086 第 8 条的销售流程设置页。
  'seal_type',
  'quotation_method',
  'logistics_company',
  'delivery_method',
  'trade_terms',
] as const;

export type BizDictType = (typeof BIZ_DICT_TYPES)[number];

/**
 * 客户档案字段下拉来源的九类。读这些类型除了 `bizDict.view`，还要客户档案的读授权
 * （`customers.view`，与客户端点同一个判定）：持有字典读授权的仓库、财务、采购不该经接口
 * 读到客户相关的取值。其它类型不受影响。
 */
export const CUSTOMER_DICT_TYPES = [
  'customer_source',
  'company_scale',
  'customer_tag',
  'social_media_type',
  'decision_role',
  'contact_method',
  'trade_type',
  'customer_level',
  'follow_up_status',
] as const;

export const isCustomerDictType = (dictType: string): boolean =>
  (CUSTOMER_DICT_TYPES as readonly string[]).includes(dictType);

/**
 * 客户与供应商联系人的通用枚举（2026-12-07 裁决）。这两类不是客户数据：
 * 供应商联系人小表也用它们。读这两类时 `customers.view` 或 `suppliers.view`
 * 任一即可；其余七类客户档案字典仍只认 `customers.view`。
 */
export const PARTY_CONTACT_DICT_TYPES = [
  'social_media_type',
  'decision_role',
] as const;

export const isPartyContactDictType = (dictType: string): boolean =>
  (PARTY_CONTACT_DICT_TYPES as readonly string[]).includes(dictType);

export const DICT_TYPE_LABEL_KEYS: Readonly<
  Record<BizDictType, string>
> = Object.fromEntries(
  BIZ_DICT_TYPES.map((type) => [type, `bizDict.types.${type}`]),
) as Readonly<Record<BizDictType, string>>;

export interface BizDictEntry {
  readonly id: string;
  readonly dictType: string;
  readonly code: string;
  readonly name: string;
  readonly rate: number | null;
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly description: string | null;
  readonly isDefault: boolean;
  readonly sort: number;
  readonly status: 'active' | 'inactive';
  readonly createdAt: string;
  readonly updatedAt: string;
  // createdById 是审计列，任何读响应都不回。
}

export interface BizDictCreateInput {
  readonly dictType: string;
  readonly code: string;
  readonly name: string;
  readonly rate?: number;
  readonly startDate?: string;
  readonly endDate?: string;
  readonly description?: string;
  readonly isDefault?: boolean;
  readonly sort?: number;
}

export interface BizDictUpdateInput {
  readonly name?: string;
  readonly rate?: number | null;
  readonly startDate?: string | null;
  readonly endDate?: string | null;
  readonly description?: string | null;
  readonly isDefault?: boolean;
  readonly sort?: number;
  readonly status?: 'active' | 'inactive';
}

export type BizDictRuleCode =
  | 'type-invalid'
  | 'code-taken'
  | 'code-immutable'
  | 'empty-patch'
  | 'field-not-applicable'
  | 'value-invalid'
  | 'code-inactive'
  | 'not-found'
  | 'type-locked';

/**
 * RS-SET-007：旧系统把社媒类型当系统默认清单，12 个取值不许改名、不许停用、不许删。
 * 锁在服务层而不是端点层，导入工具与任何服务调用都绕不过去；新建仍允许（仓库不预录值）。
 * 没有 DELETE 路由，所以「不可删」由路由面保证。
 */
export const LOCKED_DICT_TYPES: readonly BizDictType[] = ['social_media_type'];

export const isLockedDictType = (dictType: string): boolean =>
  (LOCKED_DICT_TYPES as readonly string[]).includes(dictType);

/** 服务层的规则错误；端点按 code 映射到设计里的 `DICT_*` 规则码。 */
export class BizDictRuleError extends Error {
  public constructor(
    readonly code: BizDictRuleCode,
    readonly detail?: string,
  ) {
    super(`Business dictionary rule violated: ${code}`);
    this.name = 'BizDictRuleError';
  }
}

function fail(code: BizDictRuleCode, detail?: string): never {
  throw new BizDictRuleError(code, detail);
}

/** `dictType` 必须落在九个首批类型里。 */
export function assertDictType(dictType: string): BizDictType {
  if (!(BIZ_DICT_TYPES as readonly string[]).includes(dictType)) {
    fail('type-invalid', dictType);
  }
  return dictType as BizDictType;
}

interface ApplicableFields {
  readonly rate?: unknown;
  readonly startDate?: unknown;
  readonly endDate?: unknown;
  readonly description?: unknown;
}

/** 给不适用该字段的类型填值（含 PATCH 传 null 清空）都拒绝。 */
export function assertApplicableFields(
  dictType: BizDictType,
  input: ApplicableFields,
): void {
  const present = (value: unknown): boolean => value !== undefined;
  if (dictType !== 'tax_rate' && present(input.rate)) {
    fail('field-not-applicable', 'rate');
  }
  if (dictType !== 'project') {
    for (const field of ['startDate', 'endDate', 'description'] as const) {
      if (present(input[field])) {
        fail('field-not-applicable', field);
      }
    }
  }
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

function validDate(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    DATE_PATTERN.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
  );
}

interface EntryValues {
  readonly name?: unknown;
  readonly rate?: unknown;
  readonly startDate?: unknown;
  readonly endDate?: unknown;
}

/** 名称非空、税率是 0 到 100 的两位小数、结束日期不早于开始日期。 */
export function assertEntryValues(input: EntryValues): void {
  if (input.name !== undefined) {
    if (typeof input.name !== 'string' || input.name.trim() === '') {
      fail('value-invalid', 'name');
    }
  }
  if (input.rate !== undefined && input.rate !== null) {
    if (
      typeof input.rate !== 'number' ||
      !Number.isFinite(input.rate) ||
      input.rate < 0 ||
      input.rate > 100 ||
      Math.abs(input.rate * 100 - Math.round(input.rate * 100)) > 1e-9
    ) {
      fail('value-invalid', 'rate');
    }
  }
  for (const field of ['startDate', 'endDate'] as const) {
    const value = input[field];
    if (value !== undefined && value !== null && !validDate(value)) {
      fail('value-invalid', field);
    }
  }
  if (
    validDate(input.startDate) &&
    validDate(input.endDate) &&
    input.endDate < input.startDate
  ) {
    fail('value-invalid', 'endDate');
  }
}

/**
 * 给各单据的写服务共用：给定码必须都是该类型里 `active` 的一行。
 * 调用方把 `code-inactive` 映射成自己的 `*_DICT_CODE_INVALID`；不复制校验逻辑。
 */
export async function assertActiveCodes(
  tx: DatabaseConnection,
  dictType: string,
  codes: readonly string[],
): Promise<void> {
  const wanted = [...new Set(codes)];
  if (wanted.length === 0) {
    return;
  }
  const active = await tx
    .repository<BizDictEntry>('bizDictEntries')
    .findMany({ filter: { dictType, status: 'active' } });
  const known = new Set(active.map((entry) => entry.code));
  for (const code of wanted) {
    if (!known.has(code)) {
      fail('code-inactive', code);
    }
  }
}

/**
 * 草稿语义（R-120 第一片）：给定码只要在该类型里存在即可，停用的也放行。
 * 引用不存在仍用同一个 code-inactive，调用方照旧映射成 *_DICT_CODE_INVALID。
 */
export async function assertKnownCodes(
  tx: DatabaseConnection,
  dictType: string,
  codes: readonly string[],
): Promise<void> {
  const wanted = [...new Set(codes)];
  if (wanted.length === 0) {
    return;
  }
  const all = await tx
    .repository<BizDictEntry>('bizDictEntries')
    .findMany({ filter: { dictType } });
  const known = new Set(all.map((entry) => entry.code));
  for (const code of wanted) {
    if (!known.has(code)) {
      fail('code-inactive', code);
    }
  }
}

interface StoredEntry {
  readonly id: string;
  readonly dictType: string;
  readonly code: string;
  readonly name: string;
  readonly rate: number | string | null;
  readonly startDate: string | Date | null;
  readonly endDate: string | Date | null;
  readonly description: string | null;
  readonly isDefault: boolean;
  readonly sort: number;
  readonly status: 'active' | 'inactive';
  readonly createdById: string;
  readonly createdAt: string | Date;
  readonly updatedAt: string | Date;
}

const iso = (value: string | Date): string =>
  value instanceof Date ? value.toISOString() : String(value);

const day = (value: string | Date | null): string | null =>
  value === null ? null : dateOnly(value);

const view = (row: StoredEntry): BizDictEntry => ({
  id: row.id,
  dictType: row.dictType,
  code: row.code,
  name: row.name,
  rate: row.rate === null ? null : Number(row.rate),
  startDate: day(row.startDate),
  endDate: day(row.endDate),
  description: row.description,
  isDefault: row.isDefault,
  sort: Number(row.sort),
  status: row.status,
  createdAt: iso(row.createdAt),
  updatedAt: iso(row.updatedAt),
});

const compareEntries = (left: BizDictEntry, right: BizDictEntry): number => {
  // 混列时先按分组排，同组再按 sort / code；只看一组时这一层相等，排序不变。
  if (left.dictType !== right.dictType)
    return left.dictType < right.dictType ? -1 : 1;
  if (left.sort !== right.sort) return left.sort - right.sort;
  return left.code < right.code ? -1 : left.code > right.code ? 1 : 0;
};

export interface BizDictListQuery {
  /** 不传就是所有分组混在一起；传了只看这一组。 */
  readonly dictType?: string;
  /** `all` 是在用加已停用；不带仍只回在用，别的调用方不受影响。 */
  readonly status?: 'active' | 'inactive' | 'all';
  readonly q?: string;
  readonly page: number;
  readonly pageSize: number;
  /**
   * 服务端按授权剔除的分组（客户相关类型没有 customers.view 时不混进来）。
   * 不是客户端能传的筛选参数，只由路由在授权后写入。
   */
  readonly excludedTypes?: readonly string[];
}

/**
 * R-101 第 2 节：trim、按空白（含全角空格）切词，每词在 code / name / description
 * 任一列里包含匹配、不分大小写（等价于每列 ILIKE '%词%'），多词同时满足。
 * 不做整串子串回退 —— `华东钢板` 找不回只在两列分别命中的行。
 */
export function searchTerms(q: string | undefined): readonly string[] {
  return (q ?? '')
    .trim()
    .split(/\s+/u)
    .filter(Boolean)
    .map((term) => term.toLowerCase());
}

const matchesTerms = (
  row: StoredEntry,
  terms: readonly string[],
): boolean => {
  if (terms.length === 0) return true;
  const fields = [row.code, row.name, row.description ?? ''].map((field) =>
    field.toLowerCase(),
  );
  return terms.every((term) => fields.some((field) => field.includes(term)));
};


/** R-079 接入：路由传来的会话操作人，与业务写入同事务追加一行。 */
export interface OperationContext {
  readonly actor: { readonly actorId: string; readonly actorName: string };
  readonly requestId: string;
}

const DICT_WHITELIST: readonly string[] = ['dictType', 'code', 'name', 'sort', 'status', 'isDefault'];

async function logOperation(
  knex: Knex,
  op: OperationContext | undefined,
  input: Omit<OperationLogInput, 'requestId' | 'whitelist' | 'sensitiveFields'>,
): Promise<void> {
  if (op === undefined) return;
  await recordOperation(knex, op.actor, {
    ...input,
    requestId: op.requestId,
    whitelist: DICT_WHITELIST,
    sensitiveFields: [],
  });
}

export interface BizDictReader {
  list(query: BizDictListQuery): Promise<{
    readonly items: readonly BizDictEntry[];
    readonly total: number;
  }>;
  detail(id: string): Promise<BizDictEntry | undefined>;
  create(
    input: BizDictCreateInput,
    actorId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<BizDictEntry>;
  update(
    id: string,
    patch: BizDictUpdateInput,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<BizDictEntry>;
  reorder(
    dictType: string,
    ids: readonly string[],
    op?: OperationContext,
  ): Promise<readonly BizDictEntry[]>;
}

export class DatabaseBizDictReader implements BizDictReader {
  public constructor(private readonly database: DatabaseManager) {}

  public async list(query: BizDictListQuery): Promise<{
    readonly items: readonly BizDictEntry[];
    readonly total: number;
  }> {
    const filter: Record<string, string> = {};
    if (query.dictType !== undefined) {
      filter.dictType = assertDictType(query.dictType);
    }
    if (query.status !== 'all') {
      filter.status = query.status ?? 'active';
    }
    const rows = await this.database
      .repository<StoredEntry>('bizDictEntries')
      .findMany({ filter });
    const excluded = new Set(query.excludedTypes ?? []);
    const terms = searchTerms(query.q);
    const items = rows
      .filter((row) => !excluded.has(row.dictType))
      .filter((row) => matchesTerms(row, terms))
      .map(view)
      .sort(compareEntries);
    const total = items.length;
    return {
      items: items.slice((query.page - 1) * query.pageSize, query.page * query.pageSize),
      total,
    };
  }

  public async detail(id: string): Promise<BizDictEntry | undefined> {
    const row = await this.database
      .repository<StoredEntry>('bizDictEntries')
      .findOne({ filter: { id } });
    return row === undefined ? undefined : view(row);
  }

  private async knex(tx?: DatabaseConnection): Promise<Knex> {
    return await (tx ?? this.database.connection()).client<Knex>();
  }

  private async inTransaction<T>(
    transaction: DatabaseConnection | undefined,
    work: (tx: DatabaseConnection) => Promise<T>,
  ): Promise<T> {
    if (transaction !== undefined) return await work(transaction);
    return await this.database.transaction(work);
  }

  public async create(
    input: BizDictCreateInput,
    actorId: string,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<BizDictEntry> {
    const dictType = assertDictType(input.dictType);
    assertApplicableFields(dictType, input);
    assertEntryValues(input);
    const now = new Date().toISOString();
    try {
      return await this.inTransaction(transaction, async (tx) => {
        const existing = await tx
          .repository<StoredEntry>('bizDictEntries')
          .findOne({ filter: { dictType, code: input.code } });
        if (existing !== undefined) {
          fail('code-taken', input.code);
        }
        await this.clearDefault(tx, dictType);
        const values = {
          id: randomUUID(),
          dictType,
          code: input.code,
          name: input.name.trim(),
          rate: input.rate ?? null,
          startDate: input.startDate ?? null,
          endDate: input.endDate ?? null,
          description: input.description ?? null,
          isDefault: input.isDefault ?? false,
          sort: input.sort ?? 0,
          status: 'active' as const,
          createdById: actorId,
          createdAt: now,
          updatedAt: now,
        };
        const { record } = await tx
          .repository<StoredEntry>('bizDictEntries')
          .createOne({ values });
        await logOperation(await this.knex(tx), op, {
          docType: 'bizDict', docId: values.id, action: 'create', changeSummary: { changed: [
            { field: 'dictType', after: dictType },
            { field: 'code', after: values.code },
            { field: 'name', after: values.name },
            { field: 'sort', after: values.sort },
            { field: 'status', after: values.status },
            { field: 'isDefault', after: values.isDefault },
          ] },
        });
        return view(record);
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error)) {
        fail('code-taken', input.code);
      }
      throw error;
    }
  }

  public async update(
    id: string,
    patch: BizDictUpdateInput,
    transaction?: DatabaseConnection,
    op?: OperationContext,
  ): Promise<BizDictEntry> {
    const keys = Object.keys(patch) as readonly (keyof BizDictUpdateInput)[];
    if (keys.length === 0) {
      fail('empty-patch');
    }
    return await this.inTransaction(transaction, async (tx) => {
      const repo = tx.repository<StoredEntry>('bizDictEntries');
      const row = await repo.findOne({ filter: { id } });
      if (row === undefined) {
        fail('not-found', id);
      }
      const dictType = assertDictType(row.dictType);
      // RS-SET-007：锁类型只允许改排序与默认项；改名、启用/停用一律 422。
      if (isLockedDictType(dictType)) {
        if (patch.name !== undefined) fail('type-locked', 'name');
        if (patch.status !== undefined) fail('type-locked', 'status');
      }
      assertApplicableFields(dictType, patch);
      // 日期互为约束：只改 endDate 时也要拿库里原有的 startDate 比较。
      assertEntryValues({
        name: patch.name ?? row.name,
        rate:
          patch.rate === undefined
            ? row.rate === null
              ? null
              : Number(row.rate)
            : patch.rate,
        startDate:
          patch.startDate === undefined ? day(row.startDate) : patch.startDate,
        endDate: patch.endDate === undefined ? day(row.endDate) : patch.endDate,
      });
      if (patch.isDefault === true) {
        await this.clearDefault(tx, dictType, id);
      }
      const { record } = await repo.updateOne({
        filter: { id },
        values: {
          ...patch,
          ...(patch.name === undefined ? {} : { name: patch.name.trim() }),
          updatedAt: new Date().toISOString(),
        },
      });
      await logOperation(await this.knex(tx), op, {
        docType: 'bizDict', docId: id, action: 'update', changeSummary: { changed: [
          ...(patch.name === undefined ? []
            : [{ field: 'name', before: row.name, after: patch.name.trim() }]),
          ...(patch.sort === undefined ? []
            : [{ field: 'sort', before: row.sort, after: patch.sort }]),
          ...(patch.status === undefined ? []
            : [{ field: 'status', before: row.status, after: patch.status }]),
          ...(patch.isDefault === undefined ? []
            : [{ field: 'isDefault', before: row.isDefault, after: patch.isDefault }]),
        ] },
      });
      return view(record);
    });
  }

  public async reorder(
    dictType: string,
    ids: readonly string[],
    op?: OperationContext,
  ): Promise<readonly BizDictEntry[]> {
    const type = assertDictType(dictType);
    return await this.database.transaction(async (tx) => {
      const repo = tx.repository<StoredEntry>('bizDictEntries');
      const rows = await repo.findMany({ filter: { dictType: type, status: 'active' } });
      const rank = new Map(ids.map((id, index) => [id, index] as const));
      // 没给到的行排在给了的行之后，相互之间仍按原来的 sort、code。
      const ordered = [...rows].sort((left, right) => {
        const a = rank.get(left.id);
        const b = rank.get(right.id);
        if (a !== undefined && b !== undefined) return a - b;
        if (a !== undefined) return -1;
        if (b !== undefined) return 1;
        return compareEntries(view(left), view(right));
      });
      for (const [index, row] of ordered.entries()) {
        await repo.updateOne({
          filter: { id: row.id },
          values: { sort: index, updatedAt: new Date().toISOString() },
        });
      }
      const after = await repo.findMany({
        filter: { dictType: type, status: 'active' },
      });
      await logOperation(await this.knex(tx), op, {
        docType: 'bizDict', docId: type, action: 'reorder', changeSummary: { changed: [
          { field: 'sort', after: ids.join(',') },
        ] },
      });
      return after.map(view).sort(compareEntries);
    });
  }

  private async clearDefault(
    tx: DatabaseConnection,
    dictType: string,
    exceptId?: string,
  ): Promise<void> {
    const repo = tx.repository<StoredEntry>('bizDictEntries');
    const defaults = await repo.findMany({
      filter: { dictType, isDefault: true },
    });
    // 逐行按主键清，不用 `$ne`：v3 的过滤简写对标量最稳。
    for (const row of defaults) {
      if (row.id === exceptId) continue;
      await repo.updateOne({
        filter: { id: row.id },
        values: { isDefault: false },
      });
    }
  }
}

export const bizDictReaderToken: ServiceToken<DatabaseBizDictReader> =
  createServiceToken<DatabaseBizDictReader>('app/biz-dict-reader');

export default class BizDictProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.biz-dict';

  public override register(): void {
    this.app.container.singleton(bizDictReaderToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      return new DatabaseBizDictReader(database);
    });
  }
}
