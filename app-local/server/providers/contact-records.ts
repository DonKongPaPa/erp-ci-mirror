import { randomUUID } from 'node:crypto';

import type { Application } from '@nocobase/app-server/application';
import {
  databaseManagerToken,
  type DatabaseConnection,
  type DatabaseManager,
} from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';
import type { Knex } from 'knex';

import { assertActiveCodes, BizDictRuleError } from './biz-dict.js';
import { employeeServiceToken, type EmployeeService } from './employee-service.js';

/**
 * 复刻补齐（客户经营与销售 第 3 条）：客户联系记录。
 *
 * 一条联系记录只挂在客户档案上；读侧不回 createdById，人员只回姓名。
 * 新建记录与客户表的两列在同一事务里维护：
 * - lastContactAt 取较大值，不回退；
 * - nextContactDate 跟随本条记录的 nextContactAt（带了才写），供「今日拟跟进」。
 */
export type ContactRecordRuleCode =
  | 'invalid'
  | 'not-found'
  | 'customer-not-found'
  | 'method-invalid';

export class ContactRecordRuleError extends Error {
  public constructor(
    readonly code: ContactRecordRuleCode,
    readonly detail?: string,
  ) {
    super(detail ?? `Contact record rule violated: ${code}`);
    this.name = 'ContactRecordRuleError';
  }
}

const fail = (code: ContactRecordRuleCode, detail?: string): never => {
  throw new ContactRecordRuleError(code, detail);
};

export interface ContactRecordRow {
  readonly id: string;
  readonly customerId: string;
  readonly contactAt: string | Date;
  readonly nextContactAt: string | Date | null;
  readonly methodCode: string | null;
  readonly contactPerson: string | null;
  readonly content: string;
  readonly createdById: string;
  readonly createdAt: string | Date;
  readonly updatedAt: string | Date;
}

interface CustomerRow {
  readonly id: string;
  readonly entityId: string;
  readonly code: string;
  readonly customerGroupCode: string | null;
  readonly levelCode: string | null;
  readonly salespersonUserId: string | null;
  readonly lastContactAt: string | Date | null;
  readonly nextContactDate: string | Date | null;
}

interface EntityRow {
  readonly id: string;
  readonly name: string;
}

export interface ContactRecordView {
  readonly id: string;
  readonly customerId: string;
  readonly contactAt: string;
  readonly nextContactAt: string | null;
  readonly methodCode: string | null;
  readonly contactPerson: string | null;
  readonly content: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ContactCustomerRef {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly groupCode: string | null;
  readonly levelCode: string | null;
  readonly salesperson: { readonly userId: string; readonly name: string | null } | null;
}

export interface ContactRecordListRow extends ContactRecordView {
  readonly customer: ContactCustomerRef;
  readonly addUserName: string | null;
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

export interface ContactPageQuery {
  readonly page: number;
  readonly pageSize: number;
}

const iso = (value: string | Date): string =>
  value instanceof Date ? value.toISOString() : String(value);

const text = (value: string | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

const instant = (value: string | null | undefined): Date | null => {
  if (value === null || value === undefined || value.trim() === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const shanghaiDay = (date: Date): string =>
  new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);

/** 上海时区某一天的 [00:00, 次日 00:00)。 */
const dayBounds = (day: string): { readonly start: Date; readonly end: Date } => {
  const start = new Date(`${day}T00:00:00+08:00`);
  return { start, end: new Date(start.getTime() + 86_400_000) };
};

const monthBounds = (day: string): { readonly start: Date; readonly end: Date } => {
  const [year, month] = day.split('-').map(Number);
  const start = new Date(`${day.slice(0, 7)}-01T00:00:00+08:00`);
  const end = new Date(Date.UTC(year, month, 1) - 8 * 3_600_000);
  return { start, end };
};

const pageOf = (query: ContactPageQuery): { start: number; take: number } => ({
  start: (query.page - 1) * query.pageSize,
  take: query.pageSize,
});

const recordView = (row: ContactRecordRow): ContactRecordView => ({
  id: row.id,
  customerId: row.customerId,
  contactAt: iso(row.contactAt),
  nextContactAt: row.nextContactAt === null || row.nextContactAt === undefined
    ? null
    : iso(row.nextContactAt),
  methodCode: row.methodCode ?? null,
  contactPerson: row.contactPerson ?? null,
  content: row.content,
  createdAt: iso(row.createdAt),
  updatedAt: iso(row.updatedAt),
});

async function namesOf(
  employees: EmployeeService,
  userIds: readonly (string | null)[],
): Promise<Map<string, string | null>> {
  const wanted = [...new Set(userIds.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const options = await employees.activePersonOptions(wanted);
  return new Map(options.map((person) => [person.userId, person.name]));
}

class ContactRecordService {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly employees: EmployeeService,
  ) {}

  private async knex(): Promise<Knex> {
    return await this.database.connection().client<Knex>();
  }

  private async customerOf(
    connection: DatabaseConnection,
    id: string,
  ): Promise<{ readonly customer: CustomerRow; readonly entity: EntityRow } | undefined> {
    const customer = await connection.repository<CustomerRow>('customers').findOne({
      filter: { id },
    });
    if (customer === undefined || customer === null) return undefined;
    const entity = await connection.repository<EntityRow>('businessEntities').findOne({
      filter: { id: customer.entityId },
    });
    if (entity === undefined || entity === null) return undefined;
    return { customer, entity };
  }

  private async customerRefs(
    knex: Knex,
    customerIds: readonly string[],
  ): Promise<Map<string, ContactCustomerRef>> {
    const wanted = [...new Set(customerIds)];
    if (wanted.length === 0) return new Map();
    const rows = (await knex('customers as c')
      .join('business_entities as e', 'e.id', 'c.entity_id')
      .select(
        'c.id as id',
        'c.code as code',
        'e.name as name',
        'c.customer_group_code as group_code',
        'c.level_code as level_code',
        'c.salesperson_user_id as salesperson_user_id',
      )
      .whereIn('c.id', wanted)) as {
      readonly id: string;
      readonly code: string;
      readonly name: string;
      readonly group_code: string | null;
      readonly level_code: string | null;
      readonly salesperson_user_id: string | null;
    }[];
    const names = await namesOf(
      this.employees,
      rows.map((row) => row.salesperson_user_id),
    );
    return new Map(rows.map((row) => [row.id, {
      id: row.id,
      code: row.code,
      name: row.name,
      groupCode: row.group_code ?? null,
      levelCode: row.level_code ?? null,
      salesperson: row.salesperson_user_id === null
        ? null
        : {
            userId: row.salesperson_user_id,
            name: names.get(row.salesperson_user_id) ?? null,
          },
    }]));
  }

  private async listRows(
    knex: Knex,
    query: ContactPageQuery & { readonly customerId?: string },
  ): Promise<{ readonly items: readonly ContactRecordListRow[]; readonly total: number }> {
    const base = knex('customer_contact_records as r');
    if (query.customerId !== undefined) void base.where('r.customer_id', query.customerId);
    const counted = await base.clone().clearSelect().count('* as count').first<{
      count?: string | number;
    }>();
    const { start, take } = pageOf(query);
    const rows = (await base
      .clone()
      .select(
        'r.id as id',
        'r.customer_id as customer_id',
        'r.contact_at as contact_at',
        'r.next_contact_at as next_contact_at',
        'r.method_code as method_code',
        'r.contact_person as contact_person',
        'r.content as content',
        'r.created_by_id as created_by_id',
        'r.created_at as created_at',
        'r.updated_at as updated_at',
      )
      .orderBy('r.contact_at', 'desc')
      .limit(take)
      .offset(start)) as (ContactRecordRow & {
      readonly customer_id: string;
      readonly contact_at: string | Date;
      readonly next_contact_at: string | Date | null;
      readonly method_code: string | null;
      readonly contact_person: string | null;
      readonly created_by_id: string;
      readonly created_at: string | Date;
      readonly updated_at: string | Date;
    })[];
    const refs = await this.customerRefs(knex, rows.map((row) => row.customer_id));
    const names = await namesOf(this.employees, rows.map((row) => row.created_by_id));
    const items = rows.map((row) => ({
      id: row.id,
      customerId: row.customer_id,
      contactAt: iso(row.contact_at),
      nextContactAt: row.next_contact_at === null ? null : iso(row.next_contact_at),
      methodCode: row.method_code ?? null,
      contactPerson: row.contact_person ?? null,
      content: row.content,
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
      customer: refs.get(row.customer_id)!,
      addUserName: names.get(row.created_by_id) ?? null,
    }));
    return { items, total: Number(counted?.count ?? 0) };
  }

  public async listForCustomer(
    customerId: string,
    query: ContactPageQuery,
  ): Promise<{ readonly items: readonly ContactRecordListRow[]; readonly total: number }> {
    const knex = await this.knex();
    const customer = await knex('customers')
      .select('id')
      .where('id', customerId)
      .first<{ readonly id: string }>();
    if (customer === undefined) fail('not-found', customerId);
    return await this.listRows(knex, { ...query, customerId });
  }

  public async create(
    customerId: string,
    input: CreateContactRecordInput,
    actorId: string,
  ): Promise<ContactRecordView> {
    return await this.database.transaction(async (tx) =>
      this.createInTransaction(tx, customerId, input, actorId));
  }

  /** 幂等收据拿到的事务连接里执行；路由的 executeIdempotentMutation 调这一层。 */
  public async createInTransaction(
    tx: DatabaseConnection,
    customerId: string,
    input: CreateContactRecordInput,
    actorId: string,
  ): Promise<ContactRecordView> {
    const contactAt = instant(input.contactAt);
    if (contactAt === null) return fail('invalid', 'contactAt');
    const nextContactAt = instant(input.nextContactAt);
    if (input.nextContactAt !== undefined && input.nextContactAt !== null &&
      input.nextContactAt.trim() !== '' && nextContactAt === null)
      return fail('invalid', 'nextContactAt');
    const content = input.content.trim();
    if (content === '' || content.length > 2000) return fail('invalid', 'content');
    const methodCode = text(input.methodCode);
    const contactPerson = text(input.contactPerson);

    const found = await this.customerOf(tx, customerId);
      if (found === undefined) return fail('customer-not-found', customerId);
      if (methodCode !== null) {
        try {
          await assertActiveCodes(tx, 'contact_method', [methodCode]);
        } catch (error) {
          if (error instanceof BizDictRuleError && error.code === 'code-inactive') {
            return fail('method-invalid', methodCode);
          }
          throw error;
        }
      }
      const now = new Date();
      const id = randomUUID();
      const { record } = await tx
        .repository<ContactRecordRow>('customerContactRecords')
        .createOne({
          values: {
            id,
            customerId,
            contactAt,
            nextContactAt,
            methodCode,
            contactPerson,
            content,
            createdById: actorId,
            createdAt: now,
            updatedAt: now,
          },
        });
      // 并发下用 SQL GREATEST 在原行上取大：先读后写会把更早的时间覆盖回去。
      const knex = await tx.client<Knex>();
      await knex('customers')
        .where({ id: customerId })
        .update({
          last_contact_at: knex.raw(
            'GREATEST(COALESCE(last_contact_at, ?), ?)',
            [contactAt, contactAt],
          ),
          ...(nextContactAt === null ? {} : { next_contact_date: nextContactAt }),
          updated_at: now,
        });
    return recordView(record);
  }

  public async listByRange(
    range: 'today' | 'month',
    query: ContactPageQuery & { readonly customerId?: string },
  ): Promise<{ readonly items: readonly ContactRecordListRow[]; readonly total: number }> {
    const knex = await this.knex();
    const day = shanghaiDay(new Date());
    const bounds = range === 'today' ? dayBounds(day) : monthBounds(day);
    const base = knex('customer_contact_records as r')
      .where('r.contact_at', '>=', bounds.start)
      .where('r.contact_at', '<', bounds.end);
    if (query.customerId !== undefined) void base.where('r.customer_id', query.customerId);
    const counted = await base.clone().clearSelect().count('* as count').first<{
      count?: string | number;
    }>();
    const { start, take } = pageOf(query);
    const rows = (await base
      .clone()
      .select(
        'r.id as id',
        'r.customer_id as customer_id',
        'r.contact_at as contact_at',
        'r.next_contact_at as next_contact_at',
        'r.method_code as method_code',
        'r.contact_person as contact_person',
        'r.content as content',
        'r.created_by_id as created_by_id',
        'r.created_at as created_at',
        'r.updated_at as updated_at',
      )
      .orderBy('r.contact_at', 'desc')
      .limit(take)
      .offset(start)) as {
      readonly id: string;
      readonly customer_id: string;
      readonly contact_at: string | Date;
      readonly next_contact_at: string | Date | null;
      readonly method_code: string | null;
      readonly contact_person: string | null;
      readonly content: string;
      readonly created_by_id: string;
      readonly created_at: string | Date;
      readonly updated_at: string | Date;
    }[];
    const refs = await this.customerRefs(knex, rows.map((row) => row.customer_id));
    const names = await namesOf(this.employees, rows.map((row) => row.created_by_id));
    return {
      items: rows.map((row) => ({
        id: row.id,
        customerId: row.customer_id,
        contactAt: iso(row.contact_at),
        nextContactAt: row.next_contact_at === null ? null : iso(row.next_contact_at),
        methodCode: row.method_code ?? null,
        contactPerson: row.contact_person ?? null,
        content: row.content,
        createdAt: iso(row.created_at),
        updatedAt: iso(row.updated_at),
        customer: refs.get(row.customer_id)!,
        addUserName: names.get(row.created_by_id) ?? null,
      })),
      total: Number(counted?.count ?? 0),
    };
  }

  public async followUps(
    type: 'planned' | 'done',
    query: ContactPageQuery,
  ): Promise<{
    readonly items: readonly {
      readonly customer: ContactCustomerRef;
      readonly contactAt: string | null;
      readonly nextContactDate: string | null;
      readonly content: string | null;
    }[];
    readonly total: number;
  }> {
    const knex = await this.knex();
    const bounds = dayBounds(shanghaiDay(new Date()));
    const { start, take } = pageOf(query);
    if (type === 'planned') {
      const base = knex('customers as c')
        .join('business_entities as e', 'e.id', 'c.entity_id')
        .where('c.next_contact_date', '>=', bounds.start)
        .where('c.next_contact_date', '<', bounds.end);
      const counted = await base.clone().clearSelect().count('* as count').first<{
        count?: string | number;
      }>();
      const rows = (await base
        .clone()
        .select(
          'c.id as id',
          'c.code as code',
          'e.name as name',
          'c.customer_group_code as group_code',
          'c.level_code as level_code',
          'c.salesperson_user_id as salesperson_user_id',
          'c.next_contact_date as next_contact_date',
        )
        .orderBy('c.code', 'asc')
        .limit(take)
        .offset(start)) as {
        readonly id: string;
        readonly code: string;
        readonly name: string;
        readonly group_code: string | null;
        readonly level_code: string | null;
        readonly salesperson_user_id: string | null;
        readonly next_contact_date: string | Date | null;
      }[];
      const names = await namesOf(this.employees, rows.map((row) => row.salesperson_user_id));
      return {
        items: rows.map((row) => ({
          customer: {
            id: row.id,
            code: row.code,
            name: row.name,
            groupCode: row.group_code ?? null,
            levelCode: row.level_code ?? null,
            salesperson: row.salesperson_user_id === null
              ? null
              : {
                  userId: row.salesperson_user_id,
                  name: names.get(row.salesperson_user_id) ?? null,
                },
          },
          contactAt: null,
          nextContactDate: row.next_contact_date === null
            ? null
            : iso(row.next_contact_date),
          content: null,
        })),
        total: Number(counted?.count ?? 0),
      };
    }
    const base = knex('customer_contact_records as r')
      .where('r.contact_at', '>=', bounds.start)
      .where('r.contact_at', '<', bounds.end);
    const counted = await base.clone().clearSelect().count('* as count').first<{
      count?: string | number;
    }>();
    const rows = (await base
      .clone()
      .select(
        'r.id as id',
        'r.customer_id as customer_id',
        'r.contact_at as contact_at',
        'r.content as content',
      )
      .orderBy('r.contact_at', 'desc')
      .limit(take)
      .offset(start)) as {
      readonly id: string;
      readonly customer_id: string;
      readonly contact_at: string | Date;
      readonly content: string;
    }[];
    const refs = await this.customerRefs(knex, rows.map((row) => row.customer_id));
    return {
      items: rows.map((row) => ({
        customer: refs.get(row.customer_id)!,
        contactAt: iso(row.contact_at),
        nextContactDate: null,
        content: row.content,
      })),
      total: Number(counted?.count ?? 0),
    };
  }

  public async report(
    query: ContactPageQuery & { readonly from?: string; readonly to?: string },
  ): Promise<{ readonly items: readonly ContactReportRow[]; readonly total: number }> {
    const knex = await this.knex();
    const base = knex('customer_contact_records as r')
      .join('customers as c', 'c.id', 'r.customer_id')
      .join('business_entities as e', 'e.id', 'c.entity_id');
    if (query.from !== undefined) {
      void base.where('r.contact_at', '>=', dayBounds(query.from).start);
    }
    if (query.to !== undefined) {
      void base.where('r.contact_at', '<', dayBounds(query.to).end);
    }
    const counted = await base.clone().clearSelect().count('* as count').first<{
      count?: string | number;
    }>();
    const { start, take } = pageOf(query);
    const rows = (await base
      .clone()
      .select(
        'r.contact_at as contact_at',
        'r.method_code as method_code',
        'r.contact_person as contact_person',
        'r.content as content',
        'r.created_by_id as created_by_id',
        'c.code as code',
        'c.customer_group_code as group_code',
        'c.level_code as level_code',
        'c.salesperson_user_id as salesperson_user_id',
        'e.name as name',
      )
      .orderBy('r.contact_at', 'desc')
      .limit(take)
      .offset(start)) as {
      readonly contact_at: string | Date;
      readonly method_code: string | null;
      readonly contact_person: string | null;
      readonly content: string;
      readonly created_by_id: string;
      readonly code: string;
      readonly group_code: string | null;
      readonly level_code: string | null;
      readonly salesperson_user_id: string | null;
      readonly name: string;
    }[];
    const names = await namesOf(this.employees, [
      ...rows.map((row) => row.created_by_id),
      ...rows.map((row) => row.salesperson_user_id),
    ]);
    return {
      items: rows.map((row) => ({
        customerCode: row.code,
        customerName: row.name,
        groupCode: row.group_code ?? null,
        levelCode: row.level_code ?? null,
        salespersonName: row.salesperson_user_id === null
          ? null
          : names.get(row.salesperson_user_id) ?? null,
        addUserName: names.get(row.created_by_id) ?? null,
        contactAt: iso(row.contact_at),
        methodCode: row.method_code ?? null,
        contactPerson: row.contact_person ?? null,
        content: row.content,
      })),
      total: Number(counted?.count ?? 0),
    };
  }
}

export const contactRecordServiceToken: ServiceToken<ContactRecordService> =
  createServiceToken<ContactRecordService>('app/contact-records');

export { ContactRecordService };

export default class ContactRecordsProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.contact-records';

  public override register(): void {
    this.app.container.singleton(contactRecordServiceToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      const employees = this.app.container.resolve(employeeServiceToken);
      return new ContactRecordService(database, employees);
    });
  }
}
