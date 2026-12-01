import { randomUUID } from 'node:crypto';

import type { Application } from '@nocobase/app-server/application';
import {
  databaseManagerToken,
  isUniqueConstraintViolation,
  type DatabaseManager,
} from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';
import type { Knex } from 'knex';

import {
  recordOperation,
  type ChangeEntry,
  type OperationActor,
} from '../helpers/record-operation.js';
import { docFilesToken, type DocFiles, type DocFileView } from './doc-files.js';

/**
 * R-022 复刻补齐第 7 条：报价参数与报价公式的读写服务。
 *
 * 两张表、两套端点，一个复合资源 `quotationConfigs`。`expression` 只存公式编辑器的
 * 只读预览文本，**不做可执行的公式引擎**；预览端点把存下来的文本原样回，不解析、
 * 不计算、不碰报价单。输入方式收 `manual` / `auto`；最小 / 最大值可空，给了就
 * 必须最小不大于最大。附件走 `doc_files`，`ownerType = quotation_formula`。
 * `createdById` 只落库，任何读响应都不回。
 */
export type QuotationConfigRuleCode =
  | 'param-not-found'
  | 'formula-not-found'
  | 'param-name-taken'
  | 'param-range-invalid'
  | 'formula-item-invalid';

export class QuotationConfigRuleError extends Error {
  public constructor(
    readonly code: QuotationConfigRuleCode,
    readonly detail?: string,
  ) {
    super(
      detail === undefined
        ? `Quotation config rule violated: ${code}`
        : `Quotation config rule violated: ${code} (${detail})`,
    );
    this.name = 'QuotationConfigRuleError';
  }
}

function fail(code: QuotationConfigRuleCode, detail?: string): never {
  throw new QuotationConfigRuleError(code, detail);
}

export const QUOTATION_INPUT_MODES = ['manual', 'auto'] as const;
export type QuotationInputMode = (typeof QUOTATION_INPUT_MODES)[number];

export interface QuotationParam {
  readonly id: string;
  readonly name: string;
  readonly unit: string;
  readonly inputMode: QuotationInputMode;
  readonly minValue: number | null;
  readonly maxValue: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface QuotationParamInput {
  readonly name: string;
  readonly unit: string;
  readonly inputMode?: QuotationInputMode;
  readonly minValue?: number | null;
  readonly maxValue?: number | null;
}

export interface QuotationParamPatch {
  readonly name?: string;
  readonly unit?: string;
  readonly inputMode?: QuotationInputMode;
  readonly minValue?: number | null;
  readonly maxValue?: number | null;
}

export interface QuotationFormulaItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unitCode: string;
}

export interface QuotationFormula {
  readonly id: string;
  readonly name: string;
  readonly itemId: string | null;
  readonly item: QuotationFormulaItem | null;
  readonly resultCode: string;
  readonly decimalPlaces: string;
  /** 存下来的只读预览文本；不执行。 */
  readonly expression: string | null;
  readonly remark: string | null;
  readonly files: readonly DocFileView[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface QuotationFormulaInput {
  readonly name: string;
  readonly itemId?: string | null;
  readonly resultCode: string;
  readonly decimalPlaces: string;
  readonly expression?: string | null;
  readonly remark?: string | null;
  readonly fileIds?: readonly string[];
}

export interface QuotationFormulaPatch {
  readonly name?: string;
  readonly itemId?: string | null;
  readonly resultCode?: string;
  readonly decimalPlaces?: string;
  readonly expression?: string | null;
  readonly remark?: string | null;
  readonly fileIds?: readonly string[];
}

export interface QuotationParamListQuery {
  readonly q?: string;
  readonly inputMode?: QuotationInputMode;
  readonly page: number;
  readonly pageSize: number;
}

export interface QuotationFormulaListQuery {
  readonly q?: string;
  readonly itemId?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface QuotationConfigPage<T> {
  readonly items: readonly T[];
  readonly total: number;
}

/** 裸 knex 读回的是数据库列名（snake_case）；读出后在这里映射成契约里的驼峰键。 */
interface StoredParam {
  readonly id: string;
  readonly name: string;
  readonly unit: string;
  readonly input_mode: QuotationInputMode;
  readonly min_value: number | string | null;
  readonly max_value: number | string | null;
  readonly created_by_id: string;
  readonly created_at: string | Date;
  readonly updated_at: string | Date;
}

interface StoredFormula {
  readonly id: string;
  readonly name: string;
  readonly item_id: string | null;
  readonly result_code: string;
  readonly decimal_places: string;
  readonly expression: unknown;
  readonly remark: string | null;
  readonly created_by_id: string;
  readonly created_at: string | Date;
  readonly updated_at: string | Date;
}

interface ItemRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly spec: string | null;
  readonly unit_code: string;
  readonly status: string;
}

const iso = (value: string | Date): string =>
  value instanceof Date ? value.toISOString() : String(value);
const num = (value: number | string | null): number | null =>
  value === null ? null : Number(value);

/** json 列在驱动里可能是字符串，也可能已经解析；只认字符串，别的形状当没有值。 */
const expressionOf = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;

const paramView = (row: StoredParam): QuotationParam => ({
  id: row.id,
  name: row.name,
  unit: row.unit,
  inputMode: row.input_mode,
  minValue: num(row.min_value),
  maxValue: num(row.max_value),
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
});

const itemView = (row: ItemRow): QuotationFormulaItem => ({
  id: row.id,
  code: row.code,
  name: row.name,
  spec: row.spec,
  unitCode: row.unit_code,
});

function formulaView(
  row: StoredFormula,
  item: QuotationFormulaItem | null,
  files: readonly DocFileView[],
): QuotationFormula {
  return {
    id: row.id,
    name: row.name,
    itemId: row.item_id,
    item,
    resultCode: row.result_code,
    decimalPlaces: row.decimal_places,
    expression: expressionOf(row.expression),
    remark: row.remark,
    files,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function assertRange(minValue: number | null, maxValue: number | null): void {
  if (minValue !== null && maxValue !== null && minValue > maxValue) {
    fail('param-range-invalid');
  }
}

const PARAM_WHITELIST = ['name', 'unit', 'inputMode', 'minValue', 'maxValue'] as const;
const FORMULA_WHITELIST = [
  'name', 'itemId', 'resultCode', 'decimalPlaces', 'expression', 'remark',
] as const;

/** 与主会话的会话信息共用：操作人在同一事务里查姓名快照，不扩路由层授权。 */
async function operationActor(knex: Knex, userId: string): Promise<OperationActor> {
  const row = await knex<{ name: string | null }>('user')
    .select('name').where('id', userId).first();
  return { actorId: userId, actorName: row?.name ?? userId };
}

function changedOf<T extends object>(
  input: T,
  fields: readonly string[],
): ChangeEntry[] {
  const values = input as Record<string, unknown>;
  return fields
    .filter((field) => values[field] !== undefined)
    .map((field) => ({ field, after: values[field] }));
}

export interface QuotationConfigReader {
  listParams(query: QuotationParamListQuery): Promise<QuotationConfigPage<QuotationParam>>;
  listFormulas(query: QuotationFormulaListQuery): Promise<QuotationConfigPage<QuotationFormula>>;
  formulaPreview(id: string): Promise<{ readonly id: string; readonly preview: string } | undefined>;
}

export interface QuotationConfigMutations {
  createParam(input: QuotationParamInput, byUserId: string, requestId: string): Promise<QuotationParam>;
  updateParam(
    id: string, patch: QuotationParamPatch, byUserId: string, requestId: string,
  ): Promise<QuotationParam>;
  createFormula(
    input: QuotationFormulaInput, byUserId: string, requestId: string,
  ): Promise<QuotationFormula>;
  updateFormula(
    id: string, patch: QuotationFormulaPatch, byUserId: string, requestId: string,
  ): Promise<QuotationFormula>;
}

async function itemOf(knex: Knex, itemId: string | null): Promise<QuotationFormulaItem | null> {
  if (itemId === null) return null;
  const row = await knex<ItemRow>('items')
    .select('id', 'code', 'name', 'spec', 'unit_code', 'status')
    .where({ id: itemId }).first();
  return row === undefined ? null : itemView(row);
}

async function requireItem(knex: Knex, itemId: string | null): Promise<void> {
  if (itemId === null) return;
  const row = await knex<{ status: string }>('items')
    .select('status').where('id', '=', itemId).first();
  if (row === undefined || row.status !== 'active') fail('formula-item-invalid', itemId);
}

async function readFormula(
  knex: Knex,
  id: string,
  docFiles: DocFiles,
): Promise<QuotationFormula | undefined> {
  const row = await knex<StoredFormula>('quotation_formulas').where({ id }).first();
  if (row === undefined) return undefined;
  const item = await itemOf(knex, row.item_id);
  const files = await docFiles.filesOf(knex, 'quotation_formula', id);
  return formulaView(row, item, files);
}

export class DatabaseQuotationConfigReader implements QuotationConfigReader {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly docFiles: DocFiles,
  ) {}

  private async knex(): Promise<Knex> {
    return await this.database.connection().client<Knex>();
  }

  public async listParams(
    query: QuotationParamListQuery,
  ): Promise<QuotationConfigPage<QuotationParam>> {
    const knex = await this.knex();
    const base = knex<StoredParam>('quotation_params').modify((builder) => {
      if (query.inputMode !== undefined) void builder.where('input_mode', query.inputMode);
      if (query.q !== undefined && query.q !== '') {
        void builder.whereILike('name', `%${query.q}%`);
      }
    });
    const totalRow = await base.clone().count<{ count: string }>('* as count').first();
    const rows = (await base.clone()
      .orderBy('created_at', 'desc').orderBy('id', 'asc')
      .limit(query.pageSize).offset((query.page - 1) * query.pageSize)) as StoredParam[];
    return { items: rows.map(paramView), total: Number(totalRow?.count ?? 0) };
  }

  public async listFormulas(
    query: QuotationFormulaListQuery,
  ): Promise<QuotationConfigPage<QuotationFormula>> {
    const knex = await this.knex();
    const base = knex<StoredFormula>('quotation_formulas').modify((builder) => {
      if (query.itemId !== undefined) void builder.where('item_id', query.itemId);
      if (query.q !== undefined && query.q !== '') {
        void builder.whereILike('name', `%${query.q}%`);
      }
    });
    const totalRow = await base.clone().count<{ count: string }>('* as count').first();
    const rows = (await base.clone()
      .orderBy('created_at', 'desc').orderBy('id', 'asc')
      .limit(query.pageSize).offset((query.page - 1) * query.pageSize)) as StoredFormula[];
    const items: QuotationFormula[] = [];
    for (const row of rows) {
      const item = await itemOf(knex, row.item_id);
      const files = await this.docFiles.filesOf(knex, 'quotation_formula', row.id);
      items.push(formulaView(row, item, files));
    }
    return { items, total: Number(totalRow?.count ?? 0) };
  }

  public async formulaPreview(
    id: string,
  ): Promise<{ readonly id: string; readonly preview: string } | undefined> {
    const knex = await this.knex();
    const row = await knex<StoredFormula>('quotation_formulas').where({ id }).first();
    if (row === undefined) return undefined;
    return { id: row.id, preview: expressionOf(row.expression) ?? '' };
  }
}

export class DatabaseQuotationConfigMutations implements QuotationConfigMutations {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly docFiles: DocFiles,
  ) {}

  private async inTransaction<T>(
    work: (knex: Knex) => Promise<T>,
  ): Promise<T> {
    return await this.database.transaction(async (tx) => {
      const knex = await tx.client<Knex>();
      return await work(knex);
    });
  }

  public async createParam(
    input: QuotationParamInput,
    byUserId: string,
    requestId: string,
  ): Promise<QuotationParam> {
    const minValue = input.minValue ?? null;
    const maxValue = input.maxValue ?? null;
    assertRange(minValue, maxValue);
    return await this.inTransaction(async (knex) => {
      const now = new Date().toISOString();
      const values = {
        id: randomUUID(),
        name: input.name.trim(),
        unit: input.unit.trim(),
        inputMode: input.inputMode ?? 'manual',
        min_value: minValue,
        max_value: maxValue,
        createdById: byUserId,
        createdAt: now,
        updatedAt: now,
      };
      try {
        await knex('quotation_params').insert({
          id: values.id,
          name: values.name,
          unit: values.unit,
          input_mode: values.inputMode,
          min_value: minValue,
          max_value: maxValue,
          created_by_id: byUserId,
          created_at: now,
          updated_at: now,
        });
      } catch (error) {
        if (isUniqueConstraintViolation(error)) fail('param-name-taken', values.name);
        throw error;
      }
      await recordOperation(knex, await operationActor(knex, byUserId), {
        docType: 'quotationParams',
        docId: values.id,
        docNo: values.name,
        action: 'create',
        changeSummary: { changed: [
          { field: 'name', after: values.name },
          { field: 'unit', after: values.unit },
          { field: 'inputMode', after: values.inputMode },
          ...(minValue === null ? [] : [{ field: 'minValue', after: minValue }]),
          ...(maxValue === null ? [] : [{ field: 'maxValue', after: maxValue }]),
        ] },
        requestId,
        whitelist: PARAM_WHITELIST,
        sensitiveFields: [],
      });
      return paramView({
        id: values.id,
        name: values.name,
        unit: values.unit,
        input_mode: values.inputMode,
        min_value: minValue,
        max_value: maxValue,
        created_by_id: byUserId,
        created_at: now,
        updated_at: now,
      });
    });
  }

  public async updateParam(
    id: string,
    patch: QuotationParamPatch,
    byUserId: string,
    requestId: string,
  ): Promise<QuotationParam> {
    return await this.inTransaction(async (knex) => {
      const row = await knex<StoredParam>('quotation_params').where({ id }).first();
      if (row === undefined) fail('param-not-found', id);
      const next = {
        name: patch.name === undefined ? row.name : patch.name.trim(),
        unit: patch.unit === undefined ? row.unit : patch.unit.trim(),
        inputMode: patch.inputMode ?? row.input_mode,
        minValue: patch.minValue === undefined ? num(row.min_value) : patch.minValue,
        maxValue: patch.maxValue === undefined ? num(row.max_value) : patch.maxValue,
      };
      assertRange(next.minValue, next.maxValue);
      const now = new Date().toISOString();
      try {
        await knex('quotation_params').where({ id }).update({
          name: next.name,
          unit: next.unit,
          input_mode: next.inputMode,
          min_value: next.minValue,
          max_value: next.maxValue,
          updated_at: now,
        });
      } catch (error) {
        if (isUniqueConstraintViolation(error)) fail('param-name-taken', next.name);
        throw error;
      }
      await recordOperation(knex, await operationActor(knex, byUserId), {
        docType: 'quotationParams',
        docId: id,
        docNo: next.name,
        action: 'update',
        changeSummary: { changed: changedOf(patch, PARAM_WHITELIST) },
        requestId,
        whitelist: PARAM_WHITELIST,
        sensitiveFields: [],
      });
      return paramView({
        id,
        name: next.name,
        unit: next.unit,
        input_mode: next.inputMode,
        min_value: next.minValue,
        max_value: next.maxValue,
        created_by_id: row.created_by_id,
        created_at: row.created_at,
        updated_at: now,
      });
    });
  }

  public async createFormula(
    input: QuotationFormulaInput,
    byUserId: string,
    requestId: string,
  ): Promise<QuotationFormula> {
    const id = randomUUID();
    return await this.inTransaction(async (knex) => {
      const itemId = input.itemId ?? null;
      await requireItem(knex, itemId);
      const now = new Date().toISOString();
      await knex('quotation_formulas').insert({
        id,
        name: input.name.trim(),
        item_id: itemId,
        result_code: input.resultCode,
        decimal_places: input.decimalPlaces,
        expression: input.expression === undefined || input.expression === null
          ? null
          : JSON.stringify(input.expression),
        remark: input.remark ?? null,
        created_by_id: byUserId,
        created_at: now,
        updated_at: now,
      });
      await recordOperation(knex, await operationActor(knex, byUserId), {
        docType: 'quotationFormulas',
        docId: id,
        docNo: input.name.trim(),
        action: 'create',
        changeSummary: { changed: [
          { field: 'name', after: input.name.trim() },
          ...(itemId === null ? [] : [{ field: 'itemId', after: itemId }]),
          { field: 'resultCode', after: input.resultCode },
          { field: 'decimalPlaces', after: input.decimalPlaces },
          ...(input.remark === undefined || input.remark === null
            ? []
            : [{ field: 'remark', after: input.remark }]),
        ] },
        requestId,
        whitelist: FORMULA_WHITELIST,
        sensitiveFields: [],
      });
      await this.docFiles.bind(knex, 'quotation_formula', id, input.fileIds, byUserId);
      return (await readFormula(knex, id, this.docFiles))!;
    });
  }

  public async updateFormula(
    id: string,
    patch: QuotationFormulaPatch,
    byUserId: string,
    requestId: string,
  ): Promise<QuotationFormula> {
    return await this.inTransaction(async (knex) => {
      const row = await knex<StoredFormula>('quotation_formulas').where({ id }).first();
      if (row === undefined) fail('formula-not-found', id);
      const itemId = patch.itemId === undefined ? row.item_id : patch.itemId;
      await requireItem(knex, itemId);
      const now = new Date().toISOString();
      await knex('quotation_formulas').where({ id }).update({
        name: patch.name === undefined ? row.name : patch.name.trim(),
        item_id: itemId,
        result_code: patch.resultCode ?? row.result_code,
        decimal_places: patch.decimalPlaces ?? row.decimal_places,
        expression: patch.expression === undefined
          ? expressionOf(row.expression) === null ? null : JSON.stringify(expressionOf(row.expression))
          : patch.expression === null
            ? null
            : JSON.stringify(patch.expression),
        remark: patch.remark === undefined ? row.remark : patch.remark,
        updated_at: now,
      });
      await recordOperation(knex, await operationActor(knex, byUserId), {
        docType: 'quotationFormulas',
        docId: id,
        docNo: patch.name === undefined ? row.name : patch.name.trim(),
        action: 'update',
        changeSummary: { changed: changedOf(patch, FORMULA_WHITELIST) },
        requestId,
        whitelist: FORMULA_WHITELIST,
        sensitiveFields: [],
      });
      await this.docFiles.bind(knex, 'quotation_formula', id, patch.fileIds, byUserId);
      return (await readFormula(knex, id, this.docFiles))!;
    });
  }
}

export const quotationConfigReaderToken: ServiceToken<QuotationConfigReader> =
  createServiceToken<QuotationConfigReader>('app/quotation-config-reader');
export const quotationConfigMutationsToken: ServiceToken<QuotationConfigMutations> =
  createServiceToken<QuotationConfigMutations>('app/quotation-config-mutations');

export default class QuotationConfigsProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.quotation-configs';

  public override register(): void {
    const database = this.app.container.resolve(databaseManagerToken);
    const docFiles = this.app.container.resolve(docFilesToken);
    this.app.container.singleton(quotationConfigReaderToken, () =>
      new DatabaseQuotationConfigReader(database, docFiles));
    this.app.container.singleton(quotationConfigMutationsToken, () =>
      new DatabaseQuotationConfigMutations(database, docFiles));
  }
}
