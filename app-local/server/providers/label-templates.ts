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

import { recordOperation } from '../helpers/record-operation.js';

/**
 * R019-07：物品标签模板的读服务与写服务。
 *
 * 一张表 `label_templates`：名称唯一、宽高毫米、字段键数组（顺序就是打印顺序）、
 * 字号档与默认位。默认位由部分唯一索引约束全表至多一条。
 * - 响应不回 createdById，也不展开成人员信息；
 * - 删除默认模板直接 422，不自动改选另一张（默认是打印弹窗的明确指针）；
 * - 每次写都在同一个事务里追加一行操作记录（docType 固定 labelTemplate）。
 */
export const LABEL_FIELD_KEYS = [
  'itemCode', 'itemName', 'spec', 'unit', 'category', 'quantity',
] as const;
export type LabelFieldKey = (typeof LABEL_FIELD_KEYS)[number];

export const LABEL_FONT_SIZES = ['small', 'medium', 'large'] as const;
export type LabelFontSize = (typeof LABEL_FONT_SIZES)[number];

export const LABEL_SIZE_MIN_MM = 10;
export const LABEL_SIZE_MAX_MM = 300;
export const LABEL_DOC_TYPE = 'labelTemplate';

export type LabelTemplateRuleCode =
  | 'name-taken'
  | 'size-invalid'
  | 'fields-invalid'
  | 'font-invalid'
  | 'not-found'
  | 'default-cannot-delete';

export class LabelTemplateRuleError extends Error {
  public constructor(
    readonly code: LabelTemplateRuleCode,
    readonly detail?: string,
  ) {
    super(detail ?? `Label template rule violated: ${code}`);
    this.name = 'LabelTemplateRuleError';
  }
}

const fail = (code: LabelTemplateRuleCode, detail?: string): never => {
  throw new LabelTemplateRuleError(code, detail);
};

export interface LabelTemplate {
  readonly id: string;
  readonly name: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly fields: readonly LabelFieldKey[];
  readonly fontSize: LabelFontSize;
  readonly isDefault: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface LabelTemplateCreateInput {
  readonly name: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly fields: readonly string[];
  readonly fontSize?: string;
  readonly isDefault?: boolean;
}

export type LabelTemplateUpdateInput = Partial<LabelTemplateCreateInput>;

/** 路由传来的会话操作人；与业务写入同事务追加一行记录。 */
export interface LabelTemplateOperation {
  readonly actor: { readonly actorId: string; readonly actorName: string };
  readonly requestId: string;
}

interface StoredTemplate {
  readonly id: string;
  readonly name: string;
  readonly widthMm: number | string;
  readonly heightMm: number | string;
  readonly fields: readonly string[] | string;
  readonly fontSize: string;
  readonly isDefault: boolean;
  readonly createdById: string;
  readonly createdAt: Date | string;
  readonly updatedAt: Date | string;
}

const WHITELIST = [
  'name', 'widthMm', 'heightMm', 'fields', 'fontSize', 'isDefault',
] as const;

function fieldsOf(value: readonly string[] | string): readonly LabelFieldKey[] {
  if (typeof value !== 'string') return value as readonly LabelFieldKey[];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as readonly LabelFieldKey[]) : [];
  } catch {
    return [];
  }
}

const isoOf = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : value;

export function viewTemplate(row: StoredTemplate): LabelTemplate {
  return {
    id: row.id,
    name: row.name,
    widthMm: Number(row.widthMm),
    heightMm: Number(row.heightMm),
    fields: fieldsOf(row.fields),
    fontSize: row.fontSize as LabelFontSize,
    isDefault: row.isDefault,
    createdAt: isoOf(row.createdAt),
    updatedAt: isoOf(row.updatedAt),
  };
}

function assertFields(fields: readonly string[]): readonly LabelFieldKey[] {
  if (fields.length === 0) fail('fields-invalid', 'empty');
  const unique = new Set(fields);
  if (unique.size !== fields.length) fail('fields-invalid', 'duplicated');
  for (const field of fields) {
    if (!(LABEL_FIELD_KEYS as readonly string[]).includes(field)) {
      fail('fields-invalid', field);
    }
  }
  return fields as readonly LabelFieldKey[];
}

function assertSize(value: number, field: string): void {
  if (
    !Number.isFinite(value) ||
    value < LABEL_SIZE_MIN_MM ||
    value > LABEL_SIZE_MAX_MM
  ) {
    fail('size-invalid', field);
  }
}

function assertFont(value: string): LabelFontSize {
  if (!(LABEL_FONT_SIZES as readonly string[]).includes(value)) {
    fail('font-invalid', value);
  }
  return value as LabelFontSize;
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

export interface LabelTemplateService {
  list(): Promise<readonly LabelTemplate[]>;
  detail(id: string): Promise<LabelTemplate | undefined>;
  create(
    input: LabelTemplateCreateInput,
    actorId: string,
    op?: LabelTemplateOperation,
  ): Promise<LabelTemplate>;
  update(
    id: string,
    patch: LabelTemplateUpdateInput,
    op?: LabelTemplateOperation,
  ): Promise<LabelTemplate>;
  remove(id: string, op?: LabelTemplateOperation): Promise<void>;
  setDefault(id: string, op?: LabelTemplateOperation): Promise<LabelTemplate>;
}

export const labelTemplatesToken: ServiceToken<LabelTemplateService> =
  createServiceToken<LabelTemplateService>('app.label-templates');

export class DatabaseLabelTemplates implements LabelTemplateService {
  public constructor(private readonly database: DatabaseManager) {}

  private async knex(tx: DatabaseConnection): Promise<Knex> {
    return await tx.client<Knex>();
  }

  /** 逐行按主键清默认位，不用 `$ne`：v3 的过滤简写对标量最稳。 */
  private async clearDefault(
    tx: DatabaseConnection,
    exceptId?: string,
  ): Promise<void> {
    const repo = tx.repository<StoredTemplate>('labelTemplates');
    const defaults = await repo.findMany({ filter: { isDefault: true } });
    for (const row of defaults) {
      if (row.id === exceptId) continue;
      await repo.updateOne({
        filter: { id: row.id },
        values: { isDefault: false, updatedAt: new Date().toISOString() },
      });
    }
  }

  private async log(
    tx: DatabaseConnection,
    op: LabelTemplateOperation | undefined,
    input: {
      readonly docId: string;
      readonly docNo: string;
      readonly action: string;
      readonly changed: readonly {
        readonly field: string;
        readonly before?: unknown;
        readonly after?: unknown;
      }[];
    },
  ): Promise<void> {
    if (op === undefined) return;
    await recordOperation(await this.knex(tx), op.actor, {
      docType: LABEL_DOC_TYPE,
      docId: input.docId,
      docNo: input.docNo,
      action: input.action,
      changeSummary: { changed: input.changed },
      requestId: op.requestId,
      whitelist: WHITELIST,
      sensitiveFields: [],
    });
  }

  public async list(): Promise<readonly LabelTemplate[]> {
    const rows = await this.database
      .repository<StoredTemplate>('labelTemplates')
      .findMany();
    return [...rows]
      .map(viewTemplate)
      .sort((left, right) => {
        if (left.isDefault !== right.isDefault) return left.isDefault ? -1 : 1;
        return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
      });
  }

  public async detail(id: string): Promise<LabelTemplate | undefined> {
    const row = await this.database
      .repository<StoredTemplate>('labelTemplates')
      .findOne({ filter: { id } });
    return row === undefined ? undefined : viewTemplate(row);
  }

  public async create(
    input: LabelTemplateCreateInput,
    actorId: string,
    op?: LabelTemplateOperation,
  ): Promise<LabelTemplate> {
    const name = input.name.trim();
    if (name.length === 0) fail('name-taken', 'empty');
    assertSize(input.widthMm, 'widthMm');
    assertSize(input.heightMm, 'heightMm');
    const fields = assertFields(input.fields);
    const fontSize = assertFont(input.fontSize ?? 'medium');
    const isDefault = input.isDefault ?? false;

    try {
      return await this.database.transaction(async (tx) => {
        const repo = tx.repository<StoredTemplate>('labelTemplates');
        if (await repo.findOne({ filter: { name } }) !== undefined) {
          fail('name-taken', name);
        }
        if (isDefault) await this.clearDefault(tx);
        const now = new Date().toISOString();
        const { record } = await repo.createOne({
          values: {
            id: randomUUID(),
            name,
            widthMm: round1(input.widthMm),
            heightMm: round1(input.heightMm),
            fields,
            fontSize,
            isDefault,
            createdById: actorId,
            createdAt: now,
            updatedAt: now,
          },
        });
        await this.log(tx, op, {
          docId: record.id,
          docNo: record.name,
          action: 'create',
          changed: [
            { field: 'name', after: record.name },
            { field: 'widthMm', after: Number(record.widthMm) },
            { field: 'heightMm', after: Number(record.heightMm) },
            { field: 'fields', after: fieldsOf(record.fields) },
            { field: 'fontSize', after: record.fontSize },
            { field: 'isDefault', after: record.isDefault },
          ],
        });
        return viewTemplate(record);
      });
    } catch (error) {
      if (error instanceof LabelTemplateRuleError) throw error;
      if (isUniqueConstraintViolation(error)) fail('name-taken', name);
      throw error;
    }
  }

  public async update(
    id: string,
    patch: LabelTemplateUpdateInput,
    op?: LabelTemplateOperation,
  ): Promise<LabelTemplate> {
    return await this.database.transaction(async (tx) => {
      const repo = tx.repository<StoredTemplate>('labelTemplates');
      const row = await repo.findOne({ filter: { id } });
      if (row === undefined) throw new LabelTemplateRuleError('not-found', id);

      const name = patch.name === undefined ? undefined : patch.name.trim();
      if (name !== undefined) {
        if (name.length === 0) fail('name-taken', 'empty');
        const sameName = await repo.findOne({ filter: { name } });
        if (sameName !== undefined && sameName.id !== id) fail('name-taken', name);
      }
      if (patch.widthMm !== undefined) assertSize(patch.widthMm, 'widthMm');
      if (patch.heightMm !== undefined) assertSize(patch.heightMm, 'heightMm');
      const fields = patch.fields === undefined ? undefined : assertFields(patch.fields);
      const fontSize = patch.fontSize === undefined ? undefined : assertFont(patch.fontSize);

      if (patch.isDefault === true) await this.clearDefault(tx, id);
      const now = new Date().toISOString();
      const { record } = await repo.updateOne({
        filter: { id },
        values: {
          ...(name === undefined ? {} : { name }),
          ...(patch.widthMm === undefined ? {} : { widthMm: round1(patch.widthMm) }),
          ...(patch.heightMm === undefined ? {} : { heightMm: round1(patch.heightMm) }),
          ...(fields === undefined ? {} : { fields }),
          ...(fontSize === undefined ? {} : { fontSize }),
          ...(patch.isDefault === undefined ? {} : { isDefault: patch.isDefault }),
          updatedAt: now,
        },
      });
      await this.log(tx, op, {
        docId: id,
        docNo: record.name,
        action: 'update',
        changed: [
          ...(name === undefined ? [] : [{ field: 'name', before: row.name, after: name }]),
          ...(patch.widthMm === undefined ? []
            : [{ field: 'widthMm', before: Number(row.widthMm), after: round1(patch.widthMm) }]),
          ...(patch.heightMm === undefined ? []
            : [{ field: 'heightMm', before: Number(row.heightMm), after: round1(patch.heightMm) }]),
          ...(fields === undefined ? []
            : [{ field: 'fields', before: fieldsOf(row.fields), after: fields }]),
          ...(fontSize === undefined ? []
            : [{ field: 'fontSize', before: row.fontSize, after: fontSize }]),
          ...(patch.isDefault === undefined ? []
            : [{ field: 'isDefault', before: row.isDefault, after: patch.isDefault }]),
        ],
      });
      return viewTemplate(record);
    });
  }

  public async remove(id: string, op?: LabelTemplateOperation): Promise<void> {
    await this.database.transaction(async (tx) => {
      const repo = tx.repository<StoredTemplate>('labelTemplates');
      const row = await repo.findOne({ filter: { id } });
      if (row === undefined) throw new LabelTemplateRuleError('not-found', id);
      if (row.isDefault) fail('default-cannot-delete', row.name);
      await repo.deleteOne({ filter: { id } });
      await this.log(tx, op, {
        docId: id,
        docNo: row.name,
        action: 'delete',
        changed: [{ field: 'name', before: row.name }],
      });
    });
  }

  public async setDefault(
    id: string,
    op?: LabelTemplateOperation,
  ): Promise<LabelTemplate> {
    return await this.database.transaction(async (tx) => {
      const repo = tx.repository<StoredTemplate>('labelTemplates');
      const row = await repo.findOne({ filter: { id } });
      if (row === undefined) throw new LabelTemplateRuleError('not-found', id);
      const now = new Date().toISOString();
      await this.clearDefault(tx, id);
      const { record } = await repo.updateOne({
        filter: { id },
        values: { isDefault: true, updatedAt: now },
      });
      await this.log(tx, op, {
        docId: id,
        docNo: record.name,
        action: 'setDefault',
        changed: [{ field: 'isDefault', before: row.isDefault, after: true }],
      });
      return viewTemplate(record);
    });
  }
}

export default class LabelTemplatesProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.label-templates';

  public override register(): void {
    this.app.container.singleton(labelTemplatesToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      return new DatabaseLabelTemplates(database);
    });
  }
}
