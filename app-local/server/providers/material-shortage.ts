import { randomUUID } from 'node:crypto';

import type { Application } from '@nocobase/app-server/application';
import {
  databaseManagerToken,
  type DatabaseConnection,
  type DatabaseManager,
  type RepositoryPolicy,
} from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';

import { type OperationLogCall } from '../helpers/operation-log-call.js';
import { recordOperation } from '../helpers/record-operation.js';
import type { Knex } from 'knex';

import { BomRuleError } from './boms.js';
import { MAX_DEPTH, bomExploderToken, type BomExploder } from './bom-explode.js';
import { CODE_PREFIXES, codeServiceToken, type CodeService } from './codes.js';
import {
  PurchaseRequestRuleError,
  purchaseRequestsServiceToken,
  type PurchaseRequestService,
} from './purchase-requests.js';

/**
 * R-019 波 3 加片二（W3-5）：缺料查询的读写、按组数算需求、现存量对减与转请购。
 *
 * 口径写死：`demandQty = sets × Σ nodes[].effectiveQty`（唯一展开入口是
 * `/boms/explode` 的 provider，本片不另写递归）；`onHandQty` 取在用仓库的
 * stock_balances 求和，不扣在途、不算占用；`shortageQty = max(0, demand − onHand)`，
 * 缺口为负回 0，不夸大缺口。金额不进本片，两个基准价不回。
 * 转请购复用 R-021 的服务层写请购单，并在同一事务回链与置 converted。
 */
/** R-079 接入批次⑥b：缺料查询只记日期/状态/套数；转请购另记一行请购单。 */
const OPLOG_FIELDS = ['queryDate', 'status', 'sets'] as const;

export type ShortageStatus = 'draft' | 'converted' | 'void';

export type ShortageRuleCode =
  | 'invalid-input'
  | 'not-found'
  | 'not-draft'
  | 'converted'
  | 'too-many-products'
  | 'bom-not-effective'
  | 'bom-cycle'
  | 'no-selected'
  | 'department-invalid'
  | 'product-invalid'
  | 'convert-failed';

export class ShortageRuleError extends Error {
  public constructor(
    readonly code: ShortageRuleCode,
    readonly detail?: string,
  ) {
    super(detail ?? `Material shortage rule violated: ${code}`);
    this.name = 'ShortageRuleError';
  }
}

function fail(code: ShortageRuleCode, detail?: string): never {
  throw new ShortageRuleError(code, detail);
}

const MAX_PRODUCTS = 20;
const num = (value: unknown): number => Number(value);
const round4 = (value: number): number => Math.round((value + Number.EPSILON) * 10_000) / 10_000;
const isoDate = (value: string | Date): string =>
  typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10);
const isoTime = (value: string | Date): string =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString();
/** 新建不传查询日期时按 Asia/Shanghai 的当天填，不依赖进程时区。 */
const today = (): string => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());

const STRING_DATE = /^\d{4}-\d{2}-\d{2}$/u;
function queryDate(value: unknown): string {
  if (typeof value !== 'string' || !STRING_DATE.test(value)) return fail('invalid-input', 'queryDate');
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    return fail('invalid-input', 'queryDate');
  }
  return value;
}
function positive(value: unknown, field: string): number {
  const parsed = num(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fail('invalid-input', field);
  return parsed;
}

interface QueryRow {
  id: string;
  docNo: string;
  queryDate: string | Date;
  status: ShortageStatus;
  createdById: string;
  createdAt: string | Date;
  updatedAt: string | Date;
}
interface ProductRow {
  id: string;
  queryId: string;
  productId: string;
  sets: number | string;
  lockedBomId: string;
  lockedBomVersion: string;
}
interface LineRow {
  id: string;
  queryId: string;
  productRowId: string;
  itemId: string;
  demandQty: number | string;
  onHandQty: number | string;
  shortageQty: number | string;
  selected: boolean;
  purchaseRequestId: string | null;
}
interface ItemRow {
  id: string;
  code: string;
  name: string;
  spec: string | null;
  unitCode: string;
  itemType: string;
  status: string;
}

/** 恰好五列；两个基准价属于 items 上另一把动作锁，这里不取也不回。 */
interface ItemSummary {
  id: string;
  code: string;
  name: string;
  spec: string | null;
  unitCode: string;
}
export interface ProductInput {
  readonly id?: string;
  readonly productId: string;
  readonly sets: number;
}
export interface ProductView {
  readonly id: string;
  readonly productId: string;
  readonly sets: number;
  readonly lockedBomId: string;
  readonly lockedBomVersion: string;
  readonly item: ItemSummary;
}
export interface LineView {
  readonly id: string;
  readonly productRowId: string;
  readonly itemId: string;
  /** 四个数量列：上表组数随行带出，便于下表直接核对。 */
  readonly sets: number;
  readonly demandQty: number;
  readonly onHandQty: number;
  readonly shortageQty: number;
  readonly selected: boolean;
  readonly purchaseRequestId: string | null;
  readonly item: ItemSummary;
}
export interface ShortageView {
  readonly id: string;
  readonly docNo: string;
  readonly queryDate: string;
  readonly status: ShortageStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly products: readonly ProductView[];
  readonly lines: readonly LineView[];
}
export interface ShortageSummary {
  readonly id: string;
  readonly docNo: string;
  readonly queryDate: string;
  readonly status: ShortageStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}
export interface ShortageListQuery {
  readonly status?: string;
  readonly from?: string;
  readonly to?: string;
  readonly page: number;
  readonly pageSize: number;
}
export interface CreateShortageInput {
  readonly queryDate?: string;
  readonly products: readonly ProductInput[];
}
export interface UpdateShortageInput {
  readonly products?: readonly ProductInput[];
  readonly selectedLineIds?: readonly string[];
}
export interface ConvertResult {
  readonly shortageQueryId: string;
  readonly purchaseRequestIds: readonly string[];
}

const summary = (row: QueryRow): ShortageSummary => ({
  id: row.id,
  docNo: row.docNo,
  queryDate: isoDate(row.queryDate),
  status: row.status,
  createdAt: isoTime(row.createdAt),
  updatedAt: isoTime(row.updatedAt),
});

const itemSummary = (item: ItemRow | {
  id: string; code: string; name: string; spec: string | null; unitCode: string;
}): ItemSummary => ({
  id: item.id, code: item.code, name: item.name, spec: item.spec, unitCode: item.unitCode,
});

export class MaterialShortageService {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly codes: CodeService,
    private readonly exploder: BomExploder,
    private readonly purchaseRequests: PurchaseRequestService,
  ) {}

  private connection(): DatabaseConnection {
    return this.database.connection();
  }

  private async knex(tx?: DatabaseConnection): Promise<Knex> {
    return await (tx ?? this.connection()).client<Knex>();
  }

  private repository(tx?: DatabaseConnection) {
    return (tx ?? this.connection()).repository<QueryRow>('materialShortageQueries');
  }

  private async findRow(
    tx: DatabaseConnection | undefined,
    id: string,
    policy?: RepositoryPolicy,
  ): Promise<QueryRow | undefined> {
    const repository = this.repository(tx);
    const row = policy === undefined
      ? await repository.findOne({ filter: { id } })
      : await repository.withPolicy(policy).findOne({ filter: { id } });
    return typeof row?.id === 'string' ? (row as QueryRow) : undefined;
  }

  private requireRow(row: QueryRow | undefined): QueryRow {
    if (row === undefined) fail('not-found');
    return row;
  }

  /** 先授权后读内容：范围绑在仓储上，别人的单与不存在的单都是同一个 404。 */
  public async detail(id: string, policy?: RepositoryPolicy): Promise<ShortageView | undefined> {
    const row = await this.findRow(undefined, id, policy);
    return row === undefined ? undefined : await this.view(row);
  }

  public async list(
    query: ShortageListQuery,
    policy?: RepositoryPolicy,
  ): Promise<{ items: ShortageSummary[]; total: number; page: number; pageSize: number }> {
    const repository = this.repository();
    const rows = (policy === undefined
      ? await repository.findMany()
      : await repository.withPolicy(policy).findMany()) as QueryRow[];
    const visible = rows.filter((row) => {
      if (query.status !== undefined && row.status !== query.status) return false;
      const date = isoDate(row.queryDate);
      if (query.from !== undefined && date < query.from) return false;
      if (query.to !== undefined && date > query.to) return false;
      return true;
    }).sort((left, right) => {
      const a = String(left.createdAt);
      const b = String(right.createdAt);
      return a === b ? left.id.localeCompare(right.id) : b.localeCompare(a);
    });
    const start = (query.page - 1) * query.pageSize;
    return {
      items: visible.slice(start, start + query.pageSize).map(summary),
      total: visible.length,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  public async create(
    input: CreateShortageInput, actor: { readonly id: string }, log?: OperationLogCall,
  ): Promise<ShortageView> {
    if (input.products === undefined || input.products.length > MAX_PRODUCTS) {
      return fail('too-many-products');
    }
    const asOf = input.queryDate === undefined ? today() : queryDate(input.queryDate);
    const products = input.products.map((row) => ({
      id: row.id,
      productId: String(row.productId ?? ''),
      sets: positive(row.sets, 'sets'),
    }));

    const id = await this.database.transaction(async (tx) => {
      const knex = await this.knex(tx);
      await this.requireProducts(tx, products.map((row) => row.productId));
      const computed = await this.expand(knex, products, asOf);
      const docNo = await this.codes.nextCode(tx, CODE_PREFIXES.materialShortage);
      const now = new Date();
      const queryId = randomUUID();
      await tx.repository<QueryRow>('materialShortageQueries').createOne({
        values: {
          id: queryId,
          docNo,
          queryDate: asOf,
          status: 'draft',
          createdById: actor.id,
          createdAt: now,
          updatedAt: now,
        },
      });
      for (const row of computed) {
        await knex('material_shortage_products').insert({
          id: randomUUID(),
          query_id: queryId,
          product_id: row.productId,
          sets: row.sets,
          locked_bom_id: row.lockedBomId,
          locked_bom_version: row.lockedBomVersion,
        });
      }
      for (const row of computed) {
        for (const line of row.lines) {
          await knex('material_shortage_lines').insert({
            id: randomUUID(),
            query_id: queryId,
            product_row_id: row.productRowId,
            item_id: line.itemId,
            demand_qty: line.demandQty,
            on_hand_qty: line.onHandQty,
            shortage_qty: line.shortageQty,
            selected: true,
            purchase_request_id: null,
          });
        }
      }
      if (log !== undefined) {
        await recordOperation(knex, log.actor, {
          docType: 'materialShortages', docId: queryId, docNo,
          action: 'create',
          changeSummary: { changed: [
            { field: 'queryDate', after: asOf },
            { field: 'status', after: 'draft' },
            { field: 'sets', after: products.map((row) => row.sets).join(',') },
          ] },
          requestId: log.requestId,
          whitelist: OPLOG_FIELDS,
          sensitiveFields: [],
        });
      }
      return queryId;
    });
    return this.requireView(await this.detail(id));
  }

  public async update(
    id: string,
    input: UpdateShortageInput,
    policy?: RepositoryPolicy,
    log?: OperationLogCall,
  ): Promise<ShortageView> {
    await this.database.transaction(async (tx) => {
      const current = this.requireRow(await this.findRow(tx, id, policy));
      if (current.status !== 'draft') return fail('not-draft');
      const knex = await this.knex(tx);
      const previous = await tx.repository<LineRow>('materialShortageLines')
        .findMany({ filter: { queryId: id } });
      const productRows = await tx.repository<ProductRow>('materialShortageProducts')
        .findMany({ filter: { queryId: id } });
      const setsOf = new Map(productRows.map((row) => [row.id, num(row.sets)]));
      const oldSelection = new Map(previous.map((row) => [row.itemId, row.selected]));
      // 勾选只认这次请求点中的行；其 itemId 带进全量重算后的新行。
      let selection: Map<string, boolean> | undefined;
      if (input.selectedLineIds !== undefined) {
        const wanted = new Set(input.selectedLineIds);
        selection = new Map(previous.map((row) => [row.itemId, wanted.has(row.id)]));
      }
      const linked = new Map(previous
        .filter((row) => row.purchaseRequestId !== null)
        .map((row) => [row.itemId, String(row.purchaseRequestId)]));

      const products = input.products === undefined
        ? productRows.map((row) => ({
            id: row.id,
            productId: row.productId,
            sets: setsOf.get(row.id) ?? num(row.sets),
          }))
        : input.products.map((row) => ({
            id: row.id,
            productId: String(row.productId ?? ''),
            sets: positive(row.sets, 'sets'),
          }));
      if (products.length > MAX_PRODUCTS) return fail('too-many-products');
      await this.requireProducts(tx, products.map((row) => row.productId));
      const computed = await this.expand(knex, products, isoDate(current.queryDate));

      await knex('material_shortage_lines').where('query_id', id).delete();
      await knex('material_shortage_products').where('query_id', id).delete();
      for (const row of computed) {
        await knex('material_shortage_products').insert({
          id: row.productRowId,
          query_id: id,
          product_id: row.productId,
          sets: row.sets,
          locked_bom_id: row.lockedBomId,
          locked_bom_version: row.lockedBomVersion,
        });
        for (const line of row.lines) {
          await knex('material_shortage_lines').insert({
            id: randomUUID(),
            query_id: id,
            product_row_id: row.productRowId,
            item_id: line.itemId,
            demand_qty: line.demandQty,
            on_hand_qty: line.onHandQty,
            shortage_qty: line.shortageQty,
            selected: selection?.get(line.itemId) ?? oldSelection.get(line.itemId) ?? true,
            purchase_request_id: linked.get(line.itemId) ?? null,
          });
        }
      }
      await knex('material_shortage_queries').where('id', id)
        .update({ updated_at: new Date() });
      if (log !== undefined) {
        await recordOperation(knex, log.actor, {
          docType: 'materialShortages', docId: id,
          docNo: current.docNo === undefined ? null : String(current.docNo),
          action: 'update',
          changeSummary: { changed: [
            ...(input.products === undefined ? [] : [{
              field: 'sets',
              before: products.map((row) => String(setsOf.get(String(row.id ?? '')) ?? num(row.sets))).join(','),
              after: input.products.map((row) => String(row.sets)).join(','),
            }]),
          ] },
          requestId: log.requestId,
          whitelist: OPLOG_FIELDS,
          sensitiveFields: [],
        });
      }
    });
    return this.requireView(await this.detail(id, policy));
  }

  public async convert(
    id: string,
    departmentId: string,
    actor: { readonly id: string },
    policy?: RepositoryPolicy,
    log?: OperationLogCall,
  ): Promise<ConvertResult> {
    return await this.database.transaction(async (tx) => {
      const current = this.requireRow(await this.findRow(tx, id, policy));
      if (current.status === 'converted') return fail('converted');
      if (current.status !== 'draft') return fail('not-draft');
      const knex = await this.knex(tx);
      const department = await knex<{ active: boolean }>('departments')
        .select('active').where('id', departmentId).first();
      if (department === undefined || department.active !== true) {
        return fail('department-invalid', departmentId);
      }
      const lines = await tx.repository<LineRow>('materialShortageLines')
        .findMany({ filter: { queryId: id, selected: true } });
      const transferable = lines.filter((line) =>
        num(line.shortageQty) > 0 && line.purchaseRequestId === null);
      if (transferable.length === 0) return fail('no-selected');

      let purchaseRequestId: string;
      try {
        purchaseRequestId = await this.purchaseRequests.createFromShortage(
          {
            departmentId,
            shortageQueryId: id,
            description: '',
          },
          actor,
          transferable.map((line) => ({
            itemId: line.itemId,
            qty: num(line.shortageQty),
          })),
          tx,
        );
      } catch (error) {
        if (error instanceof PurchaseRequestRuleError) {
          if (error.code === 'department-not-found' || error.code === 'department-inactive') {
            return fail('department-invalid', departmentId);
          }
          return fail('convert-failed', error.code);
        }
        throw error;
      }
      for (const line of transferable) {
        await knex('material_shortage_lines').where('id', line.id)
          .update({ purchase_request_id: purchaseRequestId });
      }
      await knex('material_shortage_queries').where('id', id)
        .update({ status: 'converted', updated_at: new Date() });
      if (log !== undefined) {
        const requestRow = await knex('purchase_requests')
          .select('doc_no as docNo').where({ id: purchaseRequestId }).first<{ docNo?: string }>();
        await recordOperation(knex, log.actor, {
          docType: 'materialShortages', docId: id,
          docNo: current.docNo === undefined ? null : String(current.docNo),
          action: 'convert',
          reason: `转为请购单 ${requestRow?.docNo ?? purchaseRequestId}`,
          changeSummary: { changed: [
            { field: 'status', before: String(current.status), after: 'converted' },
          ] },
          requestId: log.requestId,
          whitelist: OPLOG_FIELDS,
          sensitiveFields: [],
        });
        // 代建的请购单自己一行；操作人就是触发转请购的人，requestId 与父单据相同。
        await recordOperation(knex, log.actor, {
          docType: 'purchaseRequests', docId: purchaseRequestId,
          docNo: requestRow?.docNo ?? null,
          action: 'create',
          reason: `由缺料查询 ${String(current.docNo ?? id)} 转请购生成（请购单 ${requestRow?.docNo ?? purchaseRequestId}）`,
          changeSummary: { changed: [
            { field: 'status', after: 'draft' },
          ] },
          requestId: log.requestId,
          whitelist: OPLOG_FIELDS,
          sensitiveFields: [],
        });
      }
      return { shortageQueryId: id, purchaseRequestIds: [purchaseRequestId] };
    });
  }

  public async void(
    id: string, policy?: RepositoryPolicy, log?: OperationLogCall, reason?: string,
  ): Promise<ShortageView> {
    await this.database.transaction(async (tx) => {
      const current = this.requireRow(await this.findRow(tx, id, policy));
      if (current.status === 'void') return;
      const knex = await this.knex(tx);
      await knex('material_shortage_queries').where('id', id)
        .update({ status: 'void', updated_at: new Date() });
      if (log !== undefined) {
        await recordOperation(knex, log.actor, {
          docType: 'materialShortages', docId: id,
          docNo: current.docNo === undefined ? null : String(current.docNo),
          action: 'void', reason,
          changeSummary: { changed: [
            { field: 'status', before: String(current.status), after: 'void' },
          ] },
          requestId: log.requestId,
          whitelist: OPLOG_FIELDS,
          sensitiveFields: [],
        });
      }
    });
    return this.requireView(await this.detail(id, policy));
  }

  /** 同一物料跨成品行汇总为一行，四个数量列都按 4 位小数落库。 */
  private async expand(
    knex: Knex,
    products: readonly { id?: string; productId: string; sets: number }[],
    asOf: string,
  ): Promise<readonly {
    productRowId: string;
    productId: string;
    sets: number;
    lockedBomId: string;
    lockedBomVersion: string;
    lines: readonly {
      itemId: string;
      demandQty: number;
      onHandQty: number;
      shortageQty: number;
      item: ItemSummary;
    }[];
  }[]> {
    const result: {
      productRowId: string;
      productId: string;
      sets: number;
      lockedBomId: string;
      lockedBomVersion: string;
      lines: {
        itemId: string; demandQty: number; onHandQty: number;
        shortageQty: number; item: ItemSummary;
      }[];
    }[] = [];
    for (const product of products) {
      let explode;
      try {
        explode = await this.exploder.explode(product.productId, asOf, MAX_DEPTH, false);
      } catch (error) {
        if (error instanceof BomRuleError) {
          if (error.code === 'not-effective') return fail('bom-not-effective', product.productId);
          if (error.code === 'cycle') return fail('bom-cycle', product.productId);
        }
        throw error;
      }
      const sums = new Map<string, { qty: number; item: ItemSummary }>();
      for (const node of explode.nodes) {
        const current = sums.get(node.itemId) ?? { qty: 0, item: itemSummary(node.item) };
        current.qty = round4(current.qty + node.effectiveQty);
        sums.set(node.itemId, current);
      }
      const ids = [...sums.keys()];
      const onHand = ids.length === 0
        ? new Map<string, number>()
        : await this.onHandOf(knex, ids);
      const lines = [...sums.entries()].map(([itemId, value]) => {
        const demandQty = round4(product.sets * value.qty);
        const onHandQty = round4(onHand.get(itemId) ?? 0);
        // 「数量只少算」：不扣在途与占用，缺口为负回 0，绝不夸大缺口。
        const shortageQty = round4(Math.max(0, demandQty - onHandQty));
        return { itemId, demandQty, onHandQty, shortageQty, item: value.item };
      });
      result.push({
        productRowId: product.id ?? randomUUID(),
        productId: product.productId,
        sets: product.sets,
        lockedBomId: explode.root.bomId,
        lockedBomVersion: explode.root.version,
        lines,
      });
    }
    return result;
  }

  /** 现存量 = 全部在用仓库的 stock_balances 按物料求和；不扣在途、不算占用。 */
  private async onHandOf(knex: Knex, itemIds: readonly string[]): Promise<Map<string, number>> {
    const rows = await knex<{ item_id: string; qty: string | number }>('stock_balances')
      .join('warehouses', 'warehouses.id', 'stock_balances.warehouse_id')
      .where('warehouses.status', 'active')
      .whereIn('stock_balances.item_id', [...itemIds])
      .groupBy('stock_balances.item_id')
      .select('stock_balances.item_id')
      .sum('stock_balances.qty as qty');
    return new Map(rows.map((row) => [row.item_id, num(row.qty)]));
  }

  private async requireProducts(tx: DatabaseConnection, ids: readonly string[]): Promise<void> {
    for (const id of [...new Set(ids)]) {
      const row = await tx.repository<ItemRow>('items').findOne({ filter: { id } });
      if (row === undefined || row.itemType !== 'product' || row.status !== 'active') {
        return fail('product-invalid', id);
      }
    }
  }

  private async view(row: QueryRow): Promise<ShortageView> {
    const productRows = await this.connection()
      .repository<ProductRow>('materialShortageProducts')
      .findMany({ filter: { queryId: row.id } });
    const lineRows = await this.connection()
      .repository<LineRow>('materialShortageLines')
      .findMany({ filter: { queryId: row.id } });
    const productViews = await Promise.all(productRows.map(async (product) => {
      const item = await this.item(product.productId);
      return {
        id: product.id,
        productId: product.productId,
        sets: num(product.sets),
        lockedBomId: product.lockedBomId,
        lockedBomVersion: product.lockedBomVersion,
        item: itemSummary(item),
      };
    }));
    const itemIds = [...new Set(lineRows.map((line) => line.itemId))];
    const items = new Map<string, ItemSummary>();
    for (const id of itemIds) items.set(id, itemSummary(await this.item(id)));
    const setsOf = new Map(productRows.map((product) => [product.id, num(product.sets)]));
    const lineViews = lineRows.map((line) => ({
      id: line.id,
      productRowId: line.productRowId,
      itemId: line.itemId,
      sets: setsOf.get(line.productRowId) ?? 0,
      demandQty: num(line.demandQty),
      onHandQty: num(line.onHandQty),
      shortageQty: num(line.shortageQty),
      selected: line.selected === true,
      purchaseRequestId: line.purchaseRequestId ?? null,
      item: items.get(line.itemId) ?? {
        id: line.itemId, code: '', name: '', spec: null, unitCode: '',
      },
    }));
    return { ...summary(row), products: productViews, lines: lineViews };
  }

  private async item(id: string): Promise<ItemRow> {
    const row = await this.connection().repository<ItemRow>('items')
      .findOne({ filter: { id } });
    if (row === undefined) return {
      id, code: '', name: '', spec: null, unitCode: '', itemType: 'material', status: 'inactive',
    };
    return row;
  }

  private requireView(view: ShortageView | undefined): ShortageView {
    if (view === undefined) fail('not-found');
    return view;
  }
}

export const materialShortageServiceToken: ServiceToken<MaterialShortageService> =
  createServiceToken<MaterialShortageService>('app/material-shortage-service');

export default class MaterialShortageProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.material-shortage';

  public override register(): void {
    this.app.container.singleton(materialShortageServiceToken, () =>
      new MaterialShortageService(
        this.app.container.resolve(databaseManagerToken),
        this.app.container.resolve(codeServiceToken),
        this.app.container.resolve(bomExploderToken),
        this.app.container.resolve(purchaseRequestsServiceToken),
      ),
    );
  }
}
