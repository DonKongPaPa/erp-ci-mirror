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

import { CODE_PREFIXES, codeServiceToken, type CodeService } from './codes.js';
import { DocFileRuleError, docFilesToken, type DocFiles, type DocFileView } from './doc-files.js';

/**
 * 复刻补齐（采购与库存流水线，R-071 条目 10 / R-015）：供应商报价。
 *
 * 一条报价挂在「供应商 × 物品」上；读侧不回 createdById，供应商只回编号与名称、
 * 物品只回编号 / 名称 / 规格 / 单位（不回两个基准价），联系人 / 电话一律不回
 * （条目 10 的授权与暴露面）。不提供删除：作废只改 status，历史报价留给比价。
 *
 * 报价编号走统一发号器，前缀占位 `BJ`（随 R-016 待裁一并定）。`sourceKey` 是
 * 百卓导出件的稳定键，重复导入按它幂等：服务端先查重回 409，部分唯一索引兜底。
 *
 * `currentQuote` 是比价「当前报价」的读取口径（本节只把数据落点准备好，不开端点）：
 * supplierId + itemId 下 status=active 且有效期盖住 asOf 的最新一条；没有有效期
 * 的行只看最新一条。价格键是否出现由调用方按 `items.viewPurchasePrice` 裁。
 */
export type SupplierQuotationRuleCode =
  | 'invalid'
  | 'not-found'
  | 'not-active'
  | 'date-invalid'
  | 'price-invalid'
  | 'supplier-not-found'
  | 'supplier-invalid'
  | 'item-not-found'
  | 'item-inactive'
  | 'source-duplicated'
  | 'file-invalid';

export class SupplierQuotationRuleError extends Error {
  public constructor(
    readonly code: SupplierQuotationRuleCode,
    readonly detail?: string,
  ) {
    super(detail ?? `Supplier quotation rule violated: ${code}`);
    this.name = 'SupplierQuotationRuleError';
  }
}

const fail = (code: SupplierQuotationRuleCode, detail?: string): never => {
  throw new SupplierQuotationRuleError(code, detail);
};

const ACTIVE = 'active' as const;
const VOID = 'void' as const;
export type SupplierQuotationStatus = typeof ACTIVE | typeof VOID;

export interface SupplierQuotationRow {
  readonly id: string;
  readonly quotationNo: string;
  readonly sourceKey: string | null;
  readonly supplierId: string;
  readonly itemId: string;
  readonly quoteMethod: string;
  readonly quoteDate: string | Date;
  readonly validFrom: string | Date | null;
  readonly validUntil: string | Date | null;
  readonly taxIncludedPrice: string;
  readonly remark: string;
  readonly status: string;
  readonly createdById: string;
  readonly createdAt: string | Date;
  readonly updatedAt: string | Date;
}

export interface SupplierRef {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface ItemRef {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unitCode: string | null;
}

export interface SupplierQuotationView {
  readonly id: string;
  readonly quotationNo: string;
  readonly sourceKey: string | null;
  readonly supplierId: string;
  readonly itemId: string;
  readonly quoteMethod: string;
  readonly quoteDate: string;
  readonly validFrom: string | null;
  readonly validUntil: string | null;
  readonly taxIncludedPrice: number;
  readonly remark: string;
  readonly status: SupplierQuotationStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SupplierQuotationDetailView extends SupplierQuotationView {
  readonly supplier: SupplierRef;
  readonly item: ItemRef;
  readonly files: readonly DocFileView[];
}

export interface SupplierQuotationListRow extends SupplierQuotationView {
  readonly supplier: SupplierRef;
  readonly item: ItemRef;
}

export interface CreateSupplierQuotationInput {
  readonly sourceKey?: string | null;
  readonly supplierId: string;
  readonly itemId: string;
  readonly quoteMethod?: string | null;
  readonly quoteDate?: string | null;
  readonly validFrom?: string | null;
  readonly validUntil?: string | null;
  readonly taxIncludedPrice: number;
  readonly remark?: string | null;
  readonly fileIds?: readonly string[];
}

export interface UpdateSupplierQuotationInput {
  readonly sourceKey?: string | null;
  readonly supplierId?: string;
  readonly itemId?: string;
  readonly quoteMethod?: string | null;
  readonly quoteDate?: string | null;
  readonly validFrom?: string | null;
  readonly validUntil?: string | null;
  readonly taxIncludedPrice?: number;
  readonly remark?: string | null;
  readonly fileIds?: readonly string[];
}

export interface SupplierQuotationPageQuery {
  readonly supplierId?: string;
  readonly itemId?: string;
  readonly quoteMethod?: string;
  readonly from?: string;
  readonly to?: string;
  readonly validOn?: string;
  readonly q?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface CurrentQuote {
  readonly price: number;
  readonly validUntil: string | null;
  readonly source: 'quotation';
}

const iso = (value: string | Date): string =>
  value instanceof Date ? value.toISOString() : String(value);

/** date 列读回来的两种形状（pg 的字符串 / 驱动的 Date）都归一成 YYYY-MM-DD。 */
const dayText = (value: string | Date | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(value);
  }
  return String(value).slice(0, 10);
};

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

/**
 * knex 原生查询返回蛇形列名；读报价行一律用这份别名清单读成 camelCase，
 * 与仓储层（repository）回行的形状一致。带表别名的查询自己拼 `t.` 前缀。
 */
const QUOTATION_COLUMNS = [
  'id',
  'quotation_no as quotationNo',
  'source_key as sourceKey',
  'supplier_id as supplierId',
  'item_id as itemId',
  'quote_method as quoteMethod',
  'quote_date as quoteDate',
  'valid_from as validFrom',
  'valid_until as validUntil',
  'tax_included_price as taxIncludedPrice',
  'remark',
  'status',
  'created_by_id as createdById',
  'created_at as createdAt',
  'updated_at as updatedAt',
] as const;

const QUOTATION_T_COLUMNS = QUOTATION_COLUMNS.map((column) => `t.${column}`);

const dayOrNull = (value: string | null | undefined): string | null => {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

/** 上海时区的今天，YYYY-MM-DD。 */
const shanghaiToday = (now: Date): string =>
  new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);

const pageOf = (query: { page: number; pageSize: number }): { start: number; take: number } => ({
  start: (query.page - 1) * query.pageSize,
  take: query.pageSize,
});

/** 含税单价：非负、最多四位小数（decimal(18,4) 存得下的才收）。 */
const priceOf = (value: number): number | null => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0) return null;
  const scaled = value * 10_000;
  if (Math.abs(scaled - Math.round(scaled)) > 1e-6) return null;
  return value;
};

const viewOf = (row: SupplierQuotationRow): SupplierQuotationView => ({
  id: row.id,
  quotationNo: row.quotationNo,
  sourceKey: row.sourceKey ?? null,
  supplierId: row.supplierId,
  itemId: row.itemId,
  quoteMethod: row.quoteMethod,
  quoteDate: dayText(row.quoteDate) ?? '',
  validFrom: dayText(row.validFrom),
  validUntil: dayText(row.validUntil),
  taxIncludedPrice: Number(row.taxIncludedPrice),
  remark: row.remark,
  status: row.status === VOID ? VOID : ACTIVE,
  createdAt: iso(row.createdAt),
  updatedAt: iso(row.updatedAt),
});

interface SupplierProfileRow {
  readonly id: string;
  readonly code: string;
  readonly entityId: string;
}
interface EntityNameRow {
  readonly id: string;
  readonly name: string;
}
interface ItemRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unitCode: string | null;
  readonly status: string;
}

class SupplierQuotationService {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly codes: CodeService,
    private readonly docFiles: DocFiles,
  ) {}

  private async knex(): Promise<Knex> {
    return await this.database.connection().client<Knex>();
  }

  /** 往来单位存在但供应商档案不存在 → 422（非供应商）；哪里都不存在 → 404。 */
  private async supplierRef(
    connection: DatabaseConnection,
    id: string,
  ): Promise<SupplierRef> {
    const profile = await connection.repository<SupplierProfileRow>('suppliers').findOne({
      filter: { id },
    });
    if (profile !== undefined && profile !== null) {
      const entity = await connection.repository<EntityNameRow>('businessEntities').findOne({
        filter: { id: profile.entityId },
      });
      return { id: profile.id, code: profile.code, name: entity?.name ?? '' };
    }
    const customer = await connection.repository<EntityNameRow>('customers').findOne({
      filter: { id },
    });
    if (customer !== undefined && customer !== null) {
      return fail('supplier-invalid', id);
    }
    return fail('supplier-not-found', id);
  }

  private async itemOf(connection: DatabaseConnection, id: string): Promise<ItemRow> {
    const item = await connection.repository<ItemRow>('items').findOne({ filter: { id } });
    if (item === undefined || item === null) return fail('item-not-found', id);
    if (item.status !== 'active') return fail('item-inactive', id);
    return item;
  }

  private async refs(
    knex: Knex,
    supplierIds: readonly string[],
    itemIds: readonly string[],
  ): Promise<{
    readonly suppliers: Map<string, SupplierRef>;
    readonly items: Map<string, ItemRef>;
  }> {
    const wantSuppliers = [...new Set(supplierIds)];
    const wantItems = [...new Set(itemIds)];
    const supplierRows = wantSuppliers.length === 0
      ? []
      : (await knex('suppliers as s')
        .join('business_entities as e', 'e.id', 's.entity_id')
        .select('s.id as id', 's.code as code', 'e.name as name')
        .whereIn('s.id', wantSuppliers)) as {
        readonly id: string;
        readonly code: string;
        readonly name: string;
      }[];
    const itemRows = wantItems.length === 0
      ? []
      : (await knex('items')
        .select(
          'id', 'code', 'name', 'spec', 'unit_code as unitCode', 'status',
        )
        .whereIn('id', wantItems)) as ItemRow[];
    return {
      suppliers: new Map(supplierRows.map((row) => [row.id, {
        id: row.id, code: row.code, name: row.name,
      }])),
      items: new Map(itemRows.map((row) => [row.id, {
        id: row.id,
        code: row.code,
        name: row.name,
        spec: row.spec ?? null,
        unitCode: row.unitCode ?? null,
      }])),
    };
  }

  private async listRows(
    knex: Knex,
    query: SupplierQuotationPageQuery,
  ): Promise<{ readonly items: readonly SupplierQuotationListRow[]; readonly total: number }> {
    const base = knex('supplier_quotations as t');
    if (query.supplierId !== undefined) void base.where('t.supplier_id', query.supplierId);
    if (query.itemId !== undefined) void base.where('t.item_id', query.itemId);
    if (query.quoteMethod !== undefined && query.quoteMethod !== '') {
      void base.where('t.quote_method', query.quoteMethod);
    }
    if (query.from !== undefined && query.from !== '') {
      void base.where('t.quote_date', '>=', query.from);
    }
    if (query.to !== undefined && query.to !== '') {
      void base.where('t.quote_date', '<=', query.to);
    }
    if (query.validOn !== undefined && query.validOn !== '') {
      void base
        .where((scope) => {
          void scope.whereNull('t.valid_from').orWhere('t.valid_from', '<=', query.validOn!);
        })
        .where((scope) => {
          void scope.whereNull('t.valid_until').orWhere('t.valid_until', '>=', query.validOn!);
        });
    }
    if (query.q !== undefined && query.q.trim() !== '') {
      const needle = `%${query.q.trim()}%`;
      // 「物品 / 供应商」搜索：单号、物品编号 / 名称（供应商按名称要联实体，单号最常用）。
      void base
        .where((scope) => {
          void scope
            .where('t.quotation_no', 'like', needle)
            .orWhereExists((exists) => {
              void exists
                .select('x.id')
                .from('items as x')
                .whereRaw('x.id = t.item_id')
                .where((inner) => {
                  void inner.where('x.code', 'like', needle).orWhere('x.name', 'like', needle);
                });
            });
        });
    }
    const counted = await base.clone().clearSelect().count('* as count').first<{
      count?: string | number;
    }>();
    const { start, take } = pageOf(query);
    const rows = (await base
      .clone()
      .select(...QUOTATION_T_COLUMNS)
      .orderBy('t.quote_date', 'desc')
      .orderBy('t.created_at', 'desc')
      .limit(take)
      .offset(start)) as SupplierQuotationRow[];
    const maps = await this.refs(
      knex,
      rows.map((row) => row.supplierId),
      rows.map((row) => row.itemId),
    );
    const items = rows.map((row) => ({
      ...viewOf(row),
      supplier: maps.suppliers.get(row.supplierId) ?? {
        id: row.supplierId, code: '', name: '',
      },
      item: maps.items.get(row.itemId) ?? {
        id: row.itemId, code: '', name: '', spec: null, unitCode: null,
      },
    }));
    return { items, total: Number(counted?.count ?? 0) };
  }

  public async list(
    query: SupplierQuotationPageQuery,
  ): Promise<{ readonly items: readonly SupplierQuotationListRow[]; readonly total: number }> {
    return await this.listRows(await this.knex(), query);
  }

  public async detail(id: string): Promise<SupplierQuotationDetailView> {
    const knex = await this.knex();
    const row = (await knex('supplier_quotations')
      .select(...QUOTATION_COLUMNS)
      .where({ id })
      .first<SupplierQuotationRow>());
    if (row === undefined) return fail('not-found', id);
    const maps = await this.refs(knex, [row.supplierId], [row.itemId]);
    const files = await this.docFiles.filesOf(knex, 'supplier_quotation', row.id);
    return {
      ...viewOf(row),
      supplier: maps.suppliers.get(row.supplierId) ?? { id: row.supplierId, code: '', name: '' },
      item: maps.items.get(row.itemId) ?? {
        id: row.itemId, code: '', name: '', spec: null, unitCode: null,
      },
      files,
    };
  }

  private async assertQuotationDates(
    input: Pick<CreateSupplierQuotationInput, 'quoteDate' | 'validFrom' | 'validUntil'>,
    now: Date,
  ): Promise<{ readonly quoteDate: string; readonly validFrom: string | null; readonly validUntil: string | null }> {
    const quoteDate = dayOrNull(input.quoteDate) ?? shanghaiToday(now);
    if (!DAY_PATTERN.test(quoteDate)) return fail('date-invalid', 'quoteDate');
    const validFrom = dayOrNull(input.validFrom);
    if (validFrom !== null && !DAY_PATTERN.test(validFrom)) return fail('date-invalid', 'validFrom');
    const validUntil = dayOrNull(input.validUntil);
    if (validUntil !== null && !DAY_PATTERN.test(validUntil)) return fail('date-invalid', 'validUntil');
    if (validFrom !== null && validUntil !== null && validUntil < validFrom) {
      return fail('date-invalid', `${validFrom}..${validUntil}`);
    }
    return { quoteDate, validFrom, validUntil };
  }

  /** 幂等收据拿到的事务连接里执行；路由的 executeIdempotentMutation 调这一层。 */
  public async createInTransaction(
    tx: DatabaseConnection,
    input: CreateSupplierQuotationInput,
    actorId: string,
  ): Promise<SupplierQuotationDetailView> {
    const now = new Date();
    const dates = await this.assertQuotationDates(input, now);
    const price = priceOf(input.taxIncludedPrice);
    if (price === null) return fail('price-invalid', String(input.taxIncludedPrice));
    // 校验即取用：不存在 / 非供应商 / 物品缺失或停用在里面直接抛规则错误。
    await this.supplierRef(tx, input.supplierId);
    await this.itemOf(tx, input.itemId);
    const sourceKey = dayOrNull(input.sourceKey);
    const remark = input.remark === undefined || input.remark === null
      ? ''
      : input.remark.trim();
    // 长度上限由 schema 先拦（400）；这里兜不进规则码的超长按 invalid 收口。
    if (remark.length > 500) return fail('invalid', 'remark');
    const quoteMethod = input.quoteMethod === undefined || input.quoteMethod === null
      ? 'standard'
      : input.quoteMethod.trim();
    if (quoteMethod === '' || quoteMethod.length > 16) return fail('invalid', 'quoteMethod');

    if (sourceKey !== null) {
      const knex = await tx.client<Knex>();
      const clash = await knex('supplier_quotations')
        .where({ source_key: sourceKey })
        .first<{ readonly id: string }>();
      if (clash !== undefined) return fail('source-duplicated', sourceKey);
    }

    const id = randomUUID();
    const quotationNo = await this.codes.nextCode(
      tx,
      CODE_PREFIXES.supplierQuotation,
    );
    await tx.repository<SupplierQuotationRow>('supplierQuotations').createOne({
      values: {
        id,
        quotationNo,
        sourceKey,
        supplierId: input.supplierId,
        itemId: input.itemId,
        quoteMethod,
        quoteDate: dates.quoteDate,
        validFrom: dates.validFrom,
        validUntil: dates.validUntil,
        taxIncludedPrice: String(price),
        remark,
        status: ACTIVE,
        createdById: actorId,
        createdAt: now,
        updatedAt: now,
      },
    });
    await this.bindFiles(tx, id, input.fileIds, actorId);
    return await this.render(tx, id);
  }

  public async updateInTransaction(
    tx: DatabaseConnection,
    id: string,
    input: UpdateSupplierQuotationInput,
    actorId: string,
  ): Promise<SupplierQuotationDetailView> {
    const knex = await tx.client<Knex>();
    const row = await knex('supplier_quotations')
      .select(...QUOTATION_COLUMNS)
      .where({ id })
      .forUpdate()
      .first<SupplierQuotationRow>();
    if (row === undefined) return fail('not-found', id);
    if (row.status !== ACTIVE) return fail('not-active', id);

    const now = new Date();
    const dates = await this.assertQuotationDates(
      {
        quoteDate: input.quoteDate ?? dayText(row.quoteDate),
        validFrom: input.validFrom !== undefined ? input.validFrom : row.validFrom === null ? null : dayText(row.validFrom),
        validUntil: input.validUntil !== undefined ? input.validUntil : row.validUntil === null ? null : dayText(row.validUntil),
      },
      now,
    );
    const price = input.taxIncludedPrice === undefined
      ? Number(row.taxIncludedPrice)
      : priceOf(input.taxIncludedPrice);
    if (price === null) return fail('price-invalid', String(input.taxIncludedPrice));
    const sourceKey = input.sourceKey !== undefined ? dayOrNull(input.sourceKey) : row.sourceKey;
    if (sourceKey !== null && sourceKey !== row.sourceKey) {
      const clash = await knex('supplier_quotations')
        .where({ source_key: sourceKey })
        .first<{ readonly id: string }>();
      if (clash !== undefined) return fail('source-duplicated', sourceKey);
    }
    let itemOk: ItemRow | undefined;
    if (input.itemId !== undefined && input.itemId !== row.itemId) {
      itemOk = await this.itemOf(tx, input.itemId);
    }
    // supplierId 是设计「同上可选键」之一：改成另一家供应商要走建单同一套规则
    // （不存在 404 / 非供应商 422），校验即取用，不带出任何档案字段。
    let supplierOk: SupplierRef | undefined;
    if (input.supplierId !== undefined && input.supplierId !== row.supplierId) {
      supplierOk = await this.supplierRef(tx, input.supplierId);
    }
    const remark = input.remark === undefined
      ? row.remark
      : input.remark === null ? '' : input.remark.trim();
    if (remark.length > 500) return fail('invalid', 'remark');
    const quoteMethod = input.quoteMethod === undefined
      ? row.quoteMethod
      : input.quoteMethod === null ? 'standard' : input.quoteMethod.trim();
    if (quoteMethod === '' || quoteMethod.length > 16) return fail('invalid', 'quoteMethod');

    await knex('supplier_quotations')
      .where({ id })
      .update({
        ...(input.sourceKey === undefined ? {} : { source_key: sourceKey }),
        ...(itemOk === undefined ? {} : { item_id: input.itemId! }),
        ...(supplierOk === undefined ? {} : { supplier_id: input.supplierId! }),
        quote_method: quoteMethod,
        quote_date: dates.quoteDate,
        valid_from: dates.validFrom,
        valid_until: dates.validUntil,
        tax_included_price: String(price),
        remark,
        updated_at: now,
      });
    await this.bindFiles(tx, id, input.fileIds, actorId);
    return await this.render(tx, id);
  }

  public async voidInTransaction(
    tx: DatabaseConnection,
    id: string,
  ): Promise<SupplierQuotationDetailView> {
    const knex = await tx.client<Knex>();
    const row = await knex('supplier_quotations')
      .select(...QUOTATION_COLUMNS)
      .where({ id })
      .forUpdate()
      .first<SupplierQuotationRow>();
    if (row === undefined) return fail('not-found', id);
    if (row.status !== ACTIVE) return fail('not-active', id);
    await knex('supplier_quotations')
      .where({ id })
      .update({ status: VOID, updated_at: new Date() });
    return await this.render(tx, id);
  }

  /** 与档案保存同一事务整组绑定；文件非法按 R-008 的规则码收口。 */
  private async bindFiles(
    connection: DatabaseConnection,
    id: string,
    fileIds: readonly string[] | undefined,
    uploaderId: string,
  ): Promise<void> {
    if (fileIds === undefined) return;
    try {
      await this.docFiles.bind(
        await connection.client<Knex>(), 'supplier_quotation', id, fileIds, uploaderId,
      );
    } catch (error) {
      if (error instanceof DocFileRuleError) return fail('file-invalid', error.code);
      throw error;
    }
  }

  private async render(
    connection: DatabaseConnection,
    id: string,
  ): Promise<SupplierQuotationDetailView> {
    const knex = await connection.client<Knex>();
    const row = await knex('supplier_quotations')
      .select(...QUOTATION_COLUMNS)
      .where({ id })
      .first<SupplierQuotationRow>();
    if (row === undefined) return fail('not-found', id);
    const maps = await this.refs(knex, [row.supplierId], [row.itemId]);
    const files = await this.docFiles.filesOf(knex, 'supplier_quotation', row.id);
    return {
      ...viewOf(row),
      supplier: maps.suppliers.get(row.supplierId) ?? { id: row.supplierId, code: '', name: '' },
      item: maps.items.get(row.itemId) ?? {
        id: row.itemId, code: '', name: '', spec: null, unitCode: null,
      },
      files,
    };
  }

  /**
   * 比价「当前报价」的读取口径（不开端点）：有效期盖住 asOf 的最新一条优先，
   * 没有有效期覆盖时退到没有有效期的最新一条；价格是否出现由调用方按
   * `items.viewPurchasePrice` 裁。本节不改比价样例页与未实现的 compare 端点。
   */
  public async currentQuote(
    supplierId: string,
    itemId: string,
    asOf: string,
  ): Promise<CurrentQuote | undefined> {
    const knex = await this.knex();
    const rows = (await knex('supplier_quotations')
      .select(...QUOTATION_COLUMNS)
      .where({
        supplier_id: supplierId,
        item_id: itemId,
        status: ACTIVE,
      })
      .orderBy('quote_date', 'desc')
      .orderBy('created_at', 'desc')) as SupplierQuotationRow[];
    const dayOf = (value: string | Date | null): string | null => dayText(value);
    const covered = rows.filter((row) => {
      const from = dayOf(row.validFrom);
      const until = dayOf(row.validUntil);
      return (from === null || from <= asOf) && (until === null || until >= asOf);
    });
    const picked =
      covered[0] ??
      rows.find((row) => row.validFrom === null && row.validUntil === null);
    if (picked === undefined) return undefined;
    return {
      price: Number(picked.taxIncludedPrice),
      validUntil: dayOf(picked.validUntil),
      source: 'quotation',
    };
  }
}

export const supplierQuotationServiceToken: ServiceToken<SupplierQuotationService> =
  createServiceToken<SupplierQuotationService>('app/supplier-quotation-service');

export default class SupplierQuotationsProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.supplier-quotations';

  public override register(): void {
    this.app.container.singleton(
      supplierQuotationServiceToken,
      () => new SupplierQuotationService(
        this.app.container.resolve(databaseManagerToken),
        this.app.container.resolve(codeServiceToken),
        this.app.container.resolve(docFilesToken),
      ),
    );
  }
}
