import type { Application } from '@nocobase/app-server/application';
import { databaseManagerToken, type DatabaseConnection } from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';

import { peopleQueryServiceToken, type PeopleQueryService } from './departments.js';
import { recordOperation } from '../helpers/record-operation.js';
import {
  docFilesToken,
  DOC_FILE_MAX_BYTES,
  DOC_FILE_TYPES,
  DocFileRuleError,
  type DocFiles,
} from './doc-files.js';
import {
  processDocumentNotifierToken,
  type ProcessDocumentNotifier,
  type ProcessDocumentRecipient,
} from './process-document-notifications.js';

/**
 * R-067 第一片「工艺文件」的读写服务。
 *
 * 一行一版本：version 由服务端按 (itemId, docKey) 推导，用事务级咨询锁串行化，
 * 不接受客户端指定；旧行不改不删。内容和绑定交给现成 docFiles 服务，
 * 绑定与版本行同事务。变更记录只追加，收件人是通知时刻的快照。
 */
export const PROCESS_DOC_CATEGORIES = [
  'drawing',
  'workInstruction',
  'toolingPlan',
  'other',
] as const;
export type ProcessDocCategory = (typeof PROCESS_DOC_CATEGORIES)[number];
export type ProcessDocStatus = 'active' | 'disabled';

export interface ProcessDocumentRow {
  readonly id: string;
  readonly itemId: string;
  readonly docKey: string;
  readonly category: string;
  readonly name: string;
  readonly version: number;
  readonly description: string | null;
  readonly status: string;
  readonly uploaderId: string;
  readonly createdAt: string | Date;
}

export interface ProcessDocumentView {
  readonly id: string;
  readonly itemId: string;
  readonly docKey: string;
  readonly category: ProcessDocCategory;
  readonly name: string;
  readonly version: number;
  readonly description: string | null;
  readonly status: ProcessDocStatus;
  readonly item: { itemId: string; code: string; name: string };
  readonly uploader: { userId: string; name: string };
  readonly createdAt: string;
}

export interface ProcessDocumentChangeView {
  readonly id: string;
  readonly processDocumentId: string;
  readonly fromVersion: number | null;
  readonly toVersion: number;
  readonly reason: string;
  readonly actor: { userId: string; name: string };
  readonly at: string;
  readonly recipients: readonly ProcessDocumentRecipient[];
  readonly notificationsSent: number;
}

/**
 * 「近期变更」窄读视图（设计补节里的 ProcessDocumentChangeView）。
 * 指向变更后的那一版，人员只回标识与姓名；没有 fromVersion/toVersion、
 * notificationsSent 这些写端点回包才需要的键。
 */
export interface ProcessDocumentChangeListItem {
  readonly id: string;
  readonly documentId: string;
  readonly docKey: string;
  readonly version: number;
  readonly category: ProcessDocCategory;
  readonly name: string;
  readonly reason: string;
  readonly recipients: readonly { userId: string; name: string }[];
  readonly uploader: { userId: string; name: string };
  readonly item: { itemId: string; code: string; name: string };
  readonly createdAt: string;
}

export interface ProcessDocumentChangeListFilter {
  readonly itemId?: string;
  readonly category?: string;
  readonly from?: string;
  readonly to?: string;
  readonly page: number;
  readonly pageSize: number;
  /** 物料 items.view 的记录范围；undefined 表示不受限（root）。 */
  readonly allowedItemIds?: readonly string[] | undefined;
}

export interface ProcessDocumentChangeListResult {
  readonly items: readonly ProcessDocumentChangeListItem[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface CreateProcessDocumentInput {
  readonly itemId: string;
  readonly category: ProcessDocCategory;
  readonly name: string;
  readonly fileId: string;
  readonly docKey?: string;
  readonly description?: string;
}

export interface ProcessDocumentListFilter {
  readonly itemId?: string;
  readonly category?: string;
  readonly docKey?: string;
  readonly status: ProcessDocStatus | 'all';
  readonly page: number;
  readonly pageSize: number;
  /** 物料 items.view 的记录范围；undefined 表示不受限（root）。 */
  readonly allowedItemIds?: readonly string[] | undefined;
}

export interface ProcessDocumentListResult {
  readonly items: readonly ProcessDocumentView[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export type ProcessDocumentRuleCode =
  | 'item-forbidden'
  | 'not-found'
  | 'category-invalid'
  | 'file-invalid'
  | 'file-type-invalid'
  | 'file-too-large'
  | 'reason-required'
  | 'recipients-invalid'
  | 'change-duplicate'
  | 'page-invalid';

export class ProcessDocumentRuleError extends Error {
  public constructor(
    readonly code: ProcessDocumentRuleCode,
    readonly detail?: string,
  ) {
    super(
      detail === undefined
        ? `Process document rule violated: ${code}`
        : `Process document rule violated: ${code} (${detail})`,
    );
    this.name = 'ProcessDocumentRuleError';
  }
}

function fail(code: ProcessDocumentRuleCode, detail?: string): never {
  throw new ProcessDocumentRuleError(code, detail);
}

/** R-079 ⑥a：操作人由端点从会话带来；姓名与请求标识缺省时回落。 */
export interface ProcessDocumentActor {
  readonly id: string;
  readonly name?: string;
  readonly requestId?: string;
}
const opActor = (actor: ProcessDocumentActor) => ({
  actorId: actor.id, actorName: actor.name ?? actor.id,
});
const requestIdOf = (actor: ProcessDocumentActor): string => actor.requestId ?? randomUUID();

export interface ProcessDocumentsService {
  find(knex: Knex, id: string): Promise<ProcessDocumentRow | undefined>;
  list(filter: ProcessDocumentListFilter): Promise<ProcessDocumentListResult>;
  listChanges(filter: ProcessDocumentChangeListFilter): Promise<ProcessDocumentChangeListResult>;
  create(
    connection: DatabaseConnection,
    input: CreateProcessDocumentInput,
    actor: ProcessDocumentActor,
  ): Promise<ProcessDocumentView>;
  disable(
    connection: DatabaseConnection,
    id: string,
    actor: ProcessDocumentActor,
  ): Promise<{ id: string; status: 'disabled' }>;
  appendChange(
    connection: DatabaseConnection,
    id: string,
    reason: string,
    actor: ProcessDocumentActor,
    recipients?: readonly string[],
  ): Promise<ProcessDocumentChangeView>;
}

type DbRow = {
  id: string;
  item_id: string;
  doc_key: string;
  category: string;
  name: string;
  version: number | string;
  description: string | null;
  status: string;
  uploader_id: string;
  created_at: string | Date;
};

type ChangeJoinRow = {
  id: string;
  processDocumentId: string;
  reason: string;
  actorId: string;
  recipients: string;
  at: string | Date;
  docKey: string;
  version: number | string;
  category: string;
  name: string;
  itemId: string;
};

/** 收件人快照已在写端点收窄到两列；这里再收一次，坏行不会被原样透出。 */
function recipientSnapshot(raw: string): { userId: string; name: string }[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const text = (value: unknown): string => typeof value === 'string' ? value : '';
  return parsed
    .filter((entry): entry is Record<string, unknown> =>
      entry !== null && typeof entry === 'object' && !Array.isArray(entry))
    .map((entry) => ({
      userId: text(entry['userId']),
      name: text(entry['name']),
    }));
}

const docRow = (row: DbRow): ProcessDocumentRow => ({
  id: row.id,
  itemId: row.item_id,
  docKey: row.doc_key,
  category: row.category,
  name: row.name,
  version: Number(row.version),
  description: row.description,
  status: row.status,
  uploaderId: row.uploader_id,
  createdAt: row.created_at,
});

const iso = (value: string | Date): string => new Date(value).toISOString();

export class DatabaseProcessDocuments implements ProcessDocumentsService {
  public constructor(
    private readonly database: DatabaseConnection,
    private readonly docFiles: DocFiles,
    private readonly notifier: ProcessDocumentNotifier,
    private readonly people: PeopleQueryService,
  ) {}

  public async find(knex: Knex, id: string): Promise<ProcessDocumentRow | undefined> {
    const row = await knex<DbRow>('process_documents').where({ id }).first();
    return row === undefined ? undefined : docRow(row);
  }

  public async list(
    filter: ProcessDocumentListFilter,
  ): Promise<ProcessDocumentListResult> {
    const knex = await this.database.client<Knex>();
    let query = knex<DbRow>('process_documents').select('*');
    if (filter.itemId !== undefined) query = query.where('item_id', filter.itemId);
    if (filter.category !== undefined) query = query.where('category', filter.category);
    if (filter.docKey !== undefined) query = query.where('doc_key', filter.docKey);
    if (filter.allowedItemIds !== undefined) {
      if (filter.allowedItemIds.length === 0) {
        return { items: [], total: 0, page: filter.page, pageSize: filter.pageSize };
      }
      query = query.whereIn('item_id', [...filter.allowedItemIds]);
    }
    if (filter.status !== 'all') query = query.where('status', filter.status);
    const rows = await query
      .orderBy('doc_key', 'asc')
      .orderBy('version', 'desc');

    // 默认视图每个 docKey 只留最高有效版本；历史视图（all / 指定 docKey）留全部版本。
    let selected = rows;
    if (filter.status === 'active') {
      const seen = new Set<string>();
      selected = rows.filter((row) => {
        if (seen.has(row.doc_key)) return false;
        seen.add(row.doc_key);
        return true;
      });
    }
    const total = selected.length;
    const slice = selected.slice(
      (filter.page - 1) * filter.pageSize,
      filter.page * filter.pageSize,
    );
    return {
      items: await this.views(knex, slice.map(docRow)),
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }

  /**
   * 「近期变更」只读列表：变更表连接它指向的那一版，按变更时刻倒序。
   * 只回设计补节列出的键；收件人与经办人只取标识与姓名，不带文件、下载地址或人员明细。
   */
  public async listChanges(
    filter: ProcessDocumentChangeListFilter,
  ): Promise<ProcessDocumentChangeListResult> {
    const knex = await this.database.client<Knex>();
    const base = knex('process_document_changes')
      .innerJoin(
        'process_documents',
        'process_document_changes.process_document_id',
        'process_documents.id',
      )
      .modify((builder) => {
        if (filter.itemId !== undefined) void builder.where('process_documents.item_id', filter.itemId);
        if (filter.category !== undefined) void builder.where('process_documents.category', filter.category);
        if (filter.from !== undefined) void builder.where('process_document_changes.at', '>=', filter.from);
        if (filter.to !== undefined) void builder.where('process_document_changes.at', '<=', filter.to);
        if (filter.allowedItemIds !== undefined) {
          if (filter.allowedItemIds.length === 0) void builder.whereRaw('1 = 0');
          else void builder.whereIn('process_documents.item_id', [...filter.allowedItemIds]);
        }
      });
    const countRow = await base.clone()
      .clearSelect().clearOrder()
      .count<{ count: string | number }[]>({ count: '*' })
      .first();
    const total = Number(countRow?.count ?? 0);
    const rows = await base
      .select(
        'process_document_changes.id as id',
        'process_document_changes.process_document_id as processDocumentId',
        'process_document_changes.reason as reason',
        'process_document_changes.actor_id as actorId',
        'process_document_changes.recipients as recipients',
        'process_document_changes.at as at',
        'process_documents.doc_key as docKey',
        'process_documents.version as version',
        'process_documents.category as category',
        'process_documents.name as name',
        'process_documents.item_id as itemId',
      )
      .orderBy('process_document_changes.at', 'desc')
      .orderBy('process_document_changes.id', 'desc')
      .limit(filter.pageSize)
      .offset((filter.page - 1) * filter.pageSize) as ChangeJoinRow[];
    if (rows.length === 0) {
      return { items: [], total, page: filter.page, pageSize: filter.pageSize };
    }
    const itemIds = [...new Set(rows.map((row) => row.itemId))];
    const actorIds = [...new Set(rows.map((row) => row.actorId))];
    const [items, people] = await Promise.all([
      knex('items').select('id', 'code', 'name').whereIn('id', itemIds),
      this.people.byIds(actorIds),
    ]);
    const itemById = new Map(
      (items as { id: string; code: string; name: string }[]).map((item) => [item.id, item]),
    );
    const peopleById = new Map(people.map((person) => [person.id, person]));
    return {
      items: rows.map((row) => {
        const item = itemById.get(row.itemId);
        const person = peopleById.get(row.actorId);
        return {
          id: row.id,
          documentId: row.processDocumentId,
          docKey: row.docKey,
          version: Number(row.version),
          category: row.category as ProcessDocCategory,
          name: row.name,
          reason: row.reason,
          recipients: recipientSnapshot(row.recipients),
          uploader: { userId: row.actorId, name: person?.name ?? '' },
          item: {
            itemId: row.itemId,
            code: item?.code ?? '',
            name: item?.name ?? '',
          },
          createdAt: iso(row.at),
        };
      }),
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }

  public async create(
    connection: DatabaseConnection,
    input: CreateProcessDocumentInput,
    actor: ProcessDocumentActor,
  ): Promise<ProcessDocumentView> {
    const actorId = actor.id;
    if (!PROCESS_DOC_CATEGORIES.includes(input.category)) {
      fail('category-invalid', input.category);
    }
    return await connection.transaction(async (tx) => {
      const knex = await tx.client<Knex>();
      const file = await this.docFiles.find(knex, input.fileId);
      if (file === undefined || file.ownerId !== null || file.createdById !== actorId) {
        fail('file-invalid', input.fileId);
      }
      // 类型与大小再守一次：附件层上传时已经拦过，但库里可能有历史行或被直接插入的行。
      if (file.size > DOC_FILE_MAX_BYTES) fail('file-too-large', input.fileId);
      const ext = file.name.includes('.')
        ? file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase()
        : '';
      if (DOC_FILE_TYPES[file.contentType.toLowerCase()]?.includes(ext) !== true) {
        fail('file-type-invalid', input.fileId);
      }

      let docKey = input.docKey;
      if (docKey === undefined) {
        docKey = `pd-${randomUUID()}`;
      } else {
        const exists = await knex('process_documents')
          .where({ item_id: input.itemId, doc_key: docKey })
          .first<{ id: string } | undefined>();
        if (exists === undefined) fail('not-found', docKey);
      }
      // 事务级咨询锁：同一 (itemId, docKey) 的版本递增串行化。
      await knex.raw('select pg_advisory_xact_lock(hashtext(?))', [`${input.itemId}:${docKey}`]);
      const maxRow = await knex('process_documents')
        .where({ item_id: input.itemId, doc_key: docKey })
        .max<{ max: number | string | null }>('version as max')
        .first();
      const version = Number(maxRow?.max ?? 0) + 1;
      const now = new Date();
      const id = randomUUID();
      await knex('process_documents').insert({
        id,
        item_id: input.itemId,
        doc_key: docKey,
        category: input.category,
        name: input.name,
        version,
        description: input.description ?? null,
        status: 'active',
        uploader_id: actorId,
        created_at: now,
      });
      await recordOperation(knex, opActor(actor), {
        docType: 'processDocuments', docId: id,
        action: 'create',
        changeSummary: { changed: [
          { field: 'itemId', after: input.itemId },
          { field: 'docKey', after: docKey },
          { field: 'category', after: input.category },
          { field: 'name', after: input.name },
          { field: 'version', after: version },
          ...(input.description === undefined ? [] : [{ field: 'description', after: input.description }]),
        ] },
        requestId: requestIdOf(actor),
        whitelist: ['itemId', 'docKey', 'category', 'name', 'version', 'description'],
        sensitiveFields: [],
      });
      try {
        await this.docFiles.bind(knex, 'processDocument', id, [input.fileId], actorId);
      } catch (error) {
        if (error instanceof DocFileRuleError) fail('file-invalid', input.fileId);
        throw error;
      }
      const row = await this.find(knex, id);
      if (row === undefined) fail('not-found', id);
      const [created] = await this.views(knex, [row]);
      if (created === undefined) fail('not-found', id);
      return created;
    });
  }

  public async disable(
    connection: DatabaseConnection,
    id: string,
    actor: ProcessDocumentActor,
  ): Promise<{ id: string; status: 'disabled' }> {
    return await connection.transaction(async (tx) => {
      const knex = await tx.client<Knex>();
      const row = await this.find(knex, id);
      if (row === undefined) fail('not-found', id);
      if (row.status === 'disabled') return { id, status: 'disabled' as const };
      await knex('process_documents')
        .where({ id })
        .update({ status: 'disabled' });
      await recordOperation(knex, opActor(actor), {
        docType: 'processDocuments', docId: id,
        action: 'disable', reason: null,
        changeSummary: { changed: [{ field: 'status', before: row.status, after: 'disabled' }] },
        requestId: requestIdOf(actor),
        whitelist: ['status'],
        sensitiveFields: [],
      });
      return { id, status: 'disabled' as const };
    });
  }

  public async appendChange(
    connection: DatabaseConnection,
    id: string,
    reason: string,
    actor: ProcessDocumentActor,
    recipients?: readonly string[],
  ): Promise<ProcessDocumentChangeView> {
    const actorId = actor.id;
    const trimmed = reason.trim();
    if (trimmed.length === 0) fail('reason-required');
    // 显式收件人去重后最多 20 个；不传则沿用既有解析，既有调用方行为不变。
    const explicit = recipients === undefined ? undefined : [...new Set(recipients)];
    if (explicit !== undefined && explicit.length > 20) fail('recipients-invalid');
    return await connection.transaction(async (tx) => {
      const knex = await tx.client<Knex>();
      const doc = await this.find(knex, id);
      if (doc === undefined || doc.status === 'disabled') fail('not-found', id);
      const previous = await knex('process_documents')
        .where({ item_id: doc.itemId, doc_key: doc.docKey })
        .where('version', '<', doc.version)
        .max<{ max: number | string | null }>('version as max')
        .first();
      const fromVersion = previous?.max === null || previous?.max === undefined
        ? null
        : Number(previous.max);
      // 通知 recipients 照旧从权限集解析，不接显式收件人：设计「不改：通知」。
      const notified = await this.notifier.resolveRecipients();
      let snapshot: readonly ProcessDocumentRecipient[];
      if (explicit === undefined) {
        snapshot = notified;
      } else {
        const named = await this.people.byIds(explicit);
        if (named.length !== explicit.length) fail('recipients-invalid');
        const byId = new Map(named.map((person) => [person.id, person]));
        snapshot = explicit.map((userId) => ({
          userId,
          name: byId.get(userId)?.name ?? '',
        }));
      }
      const changeId = randomUUID();
      const at = new Date();
      await knex('process_document_changes').insert({
        id: changeId,
        process_document_id: id,
        from_version: fromVersion,
        to_version: doc.version,
        reason: trimmed,
        actor_id: actorId,
        at,
        recipients: JSON.stringify(snapshot),
      });
      await recordOperation(knex, opActor(actor), {
        docType: 'processDocuments', docId: id, reason: trimmed,
        action: 'append',
        changeSummary: { changed: [
          { field: 'reason', after: trimmed },
          { field: 'fromVersion', after: fromVersion },
          { field: 'toVersion', after: doc.version },
          { field: 'recipients', after: snapshot.length },
        ] },
        requestId: requestIdOf(actor),
        whitelist: ['reason', 'fromVersion', 'toVersion', 'recipients'],
        sensitiveFields: [],
      });
      // 显式收件人只进快照、不发通知；不传时沿用既有通知解析与发送。
      const notificationsSent = explicit === undefined
        ? await this.notifier.send(
          {
            changeId,
            documentName: doc.name,
            fromVersion,
            toVersion: doc.version,
            reason: trimmed,
          },
          notified,
        )
        : 0;
      const named = await this.people.byIds([actorId]);
      return {
        id: changeId,
        processDocumentId: id,
        fromVersion,
        toVersion: doc.version,
        reason: trimmed,
        actor: { userId: actorId, name: named.find((p) => p.id === actorId)?.name ?? '' },
        at: iso(at),
        recipients: snapshot,
        notificationsSent,
      };
    });
  }

  /** 列表只回约定键；物料两列、人员两列，不带邮箱、手机号、路径与价格。 */
  private async views(
    knex: Knex,
    rows: readonly ProcessDocumentRow[],
  ): Promise<readonly ProcessDocumentView[]> {
    if (rows.length === 0) return [];
    const itemIds = [...new Set(rows.map((row) => row.itemId))];
    const userIds = [...new Set(rows.map((row) => row.uploaderId))];
    const [items, people] = await Promise.all([
      knex('items')
        .select('id', 'code', 'name')
        .whereIn('id', itemIds),
      this.people.byIds(userIds),
    ]);
    const itemById = new Map(
      (items as { id: string; code: string; name: string }[]).map((item) => [item.id, item]),
    );
    const peopleById = new Map(people.map((person) => [person.id, person]));
    return rows.map((row) => {
      const item = itemById.get(row.itemId);
      const person = peopleById.get(row.uploaderId);
      return {
        id: row.id,
        itemId: row.itemId,
        docKey: row.docKey,
        category: row.category as ProcessDocCategory,
        name: row.name,
        version: row.version,
        description: row.description,
        status: row.status as ProcessDocStatus,
        item: {
          itemId: row.itemId,
          code: item?.code ?? '',
          name: item?.name ?? '',
        },
        uploader: {
          userId: row.uploaderId,
          name: person?.name ?? '',
        },
        createdAt: iso(row.createdAt),
      };
    });
  }
}

export const processDocumentsToken: ServiceToken<ProcessDocumentsService> =
  createServiceToken<ProcessDocumentsService>('app/process-documents');

export default class ProcessDocumentsProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.process-documents';

  public override register(): void {
    this.app.container.singleton(processDocumentsToken, (container) => {
      const database = container.resolve(databaseManagerToken);
      return new DatabaseProcessDocuments(
        database.connection(),
        container.resolve(docFilesToken),
        container.resolve(processDocumentNotifierToken),
        container.resolve(peopleQueryServiceToken),
      );
    });
  }
}
