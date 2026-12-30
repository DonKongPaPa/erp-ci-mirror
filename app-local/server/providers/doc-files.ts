import type { Application } from '@nocobase/app-server/application';
import { databaseManagerToken, type DatabaseManager } from '@nocobase/db';
import { driveManagerToken } from '@nocobase/app-server/drive';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';

import { type FeedbackFilesConfig } from '../config/feedback-files.js';
import { matchesAttachmentMagic } from '../helpers/attachment-magic.js';
import { type OperationLogCall } from '../helpers/operation-log-call.js';
import { recordOperation } from '../helpers/record-operation.js';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { Knex } from 'knex';

/**
 * R-021 加片「单据附件」：一张通用附件表 + 本机盘的存取。
 *
 * 存储照 R-026 第四片：应用自己调盘的 putStream / getStream，不登记插件的公开内容路由。
 * 上传的人与存储位置只留在库里，任何读响应都只回四个公开列。
 */
export const DOC_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const DOC_FILE_BODY_SLACK = 64 * 1024;
export const DOC_FILE_TYPES: Readonly<Record<string, readonly string[]>> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'application/pdf': ['pdf'],
};
export const DOC_FILE_MAX_COUNT = 10;
/** R-134：附件类别。现在只做客户确认凭据这一类；别的类别以后再加。 */
export const DOC_FILE_CATEGORIES = ['customer_confirmation'] as const;
export type DocFileCategory = (typeof DOC_FILE_CATEGORIES)[number];

/** R-079 接入批次⑥b：附件只记大小与类型，文件名可能带个人信息，只记「改过」。 */
const OPLOG_FIELDS = ['size', 'contentType'] as const;
const OPLOG_SENSITIVE = ['name'] as const;

export type DocFileRuleCode = 'file-not-found' | 'file-unavailable' | 'file-too-many' | 'type-mismatch';

export class DocFileRuleError extends Error {
  public constructor(
    readonly code: DocFileRuleCode,
    readonly detail?: string,
  ) {
    super(detail === undefined ? `Doc file rule violated: ${code}` : `Doc file rule violated: ${code} (${detail})`);
    this.name = 'DocFileRuleError';
  }
}

function fail(code: DocFileRuleCode, detail?: string): never {
  throw new DocFileRuleError(code, detail);
}

export interface DocFileRecord {
  readonly id: string;
  readonly ownerType: string;
  readonly ownerId: string | null;
  readonly name: string;
  readonly contentType: string;
  readonly size: number;
  readonly storageKey: string;
  /** 这一行在哪个盘；取内容按它选盘，不看上传时的配置。 */
  readonly disk: string;
  readonly category: string | null;
  readonly createdById: string;
  readonly createdAt: string | Date;
}

export interface DocFileView {
  readonly id: string;
  readonly name: string;
  readonly contentType: string;
  readonly size: number;
  readonly category: string | null;
}

interface DocFileRow {
  id: string;
  owner_type: string;
  owner_id: string | null;
  name: string;
  content_type: string;
  size: string | number;
  storage_key: string;
  disk: string;
  category: string | null;
  created_by_id: string;
  created_at: string | Date;
}

const view = (row: DocFileRow): DocFileView => ({
  id: row.id,
  name: row.name,
  contentType: row.content_type,
  size: Number(row.size),
  category: row.category ?? null,
});

const record = (row: DocFileRow): DocFileRecord => ({
  id: row.id,
  ownerType: row.owner_type,
  ownerId: row.owner_id,
  name: row.name,
  contentType: row.content_type,
  size: Number(row.size),
  storageKey: row.storage_key,
  disk: row.disk,
  category: row.category ?? null,
  createdById: row.created_by_id,
  createdAt: row.created_at,
});

export function validMime(value: string): string {
  return /^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/u.test(value)
    ? value.toLowerCase()
    : 'application/octet-stream';
}

export interface DocFiles {
  upload(
    file: File, uploaderId: string, log?: OperationLogCall, category?: string | null,
  ): Promise<DocFileView>;
  find(knex: Knex, id: string): Promise<DocFileRecord | undefined>;
  filesOf(knex: Knex, ownerType: string, ownerId: string): Promise<readonly DocFileView[]>;
  /** 与单据保存同一事务：整组替换；没有 fileIds 时不碰绑定。 */
  bind(
    knex: Knex,
    ownerType: string,
    ownerId: string,
    fileIds: readonly string[] | undefined,
    uploaderId: string,
  ): Promise<void>;
  /** 只绑定新增的文件，不动已属于本对象的其它文件；用于编辑时按差量同步。 */
  bindAdded(
    knex: Knex,
    ownerType: string,
    ownerId: string,
    fileIds: readonly string[],
    uploaderId: string,
  ): Promise<void>;
  /** 从本对象释放指定的文件（owner 置空），不动其它文件。 */
  release(
    knex: Knex,
    ownerType: string,
    ownerId: string,
    fileIds: readonly string[],
  ): Promise<void>;
  /**
   * R-134：按类别同步本对象的附件集合。只动这个类别的行，其它类别不碰。
   * 新绑的文件必须是本人上传的无主文件（或本来就在本对象、类别一致）；
   * 未传 fileIds 时不碰绑定。
   */
  syncCategory(
    knex: Knex,
    ownerType: string,
    ownerId: string,
    category: string,
    fileIds: readonly string[] | undefined,
    uploaderId: string,
  ): Promise<void>;
  /** R-134：释放本对象某个类别的全部附件（owner 置空）。 */
  releaseCategory(
    knex: Knex,
    ownerType: string,
    ownerId: string,
    category: string,
  ): Promise<void>;
  content(row: DocFileRecord): Promise<Readable>;
}

export class DatabaseDocFiles implements DocFiles {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly drive: DriveLike,
    private readonly storage: Pick<FeedbackFilesConfig, 'disk' | 'storagePrefix'>,
  ) {}

  public async upload(
    file: File, uploaderId: string, log?: OperationLogCall, category?: string | null,
  ): Promise<DocFileView> {
    if (file.size > DOC_FILE_MAX_BYTES) return fail('file-too-many', 'file-too-large');
    const filename = (Buffer.from(file.name).toString('utf8').split(/[\\/]/u).pop() ?? '')
      .normalize('NFC')
      // eslint-disable-next-line no-control-regex -- Strip controls from an untrusted filename.
      .replace(/[\u0000-\u001f\u007f]/gu, '')
      .trim() || 'file';
    const dot = filename.lastIndexOf('.');
    const ext = dot > 0 ? filename.slice(dot + 1).toLowerCase() : '';
    const declared = String(file.type).toLowerCase();
    if (DOC_FILE_TYPES[declared]?.includes(ext) !== true) {
      return fail('file-unavailable', 'file-type-not-allowed');
    }
    // 与反馈附件共用同一套魔数判断；不写盘不写库就先拒。
    if (!matchesAttachmentMagic(new Uint8Array(await file.arrayBuffer()), declared, ext)) {
      return fail('type-mismatch', declared);
    }
    const id = randomUUID();
    const storageKey = `${this.storage.storagePrefix}/${id}.${ext}`;
    const disk = this.drive.use(this.storage.disk);
    await disk.putStream(storageKey, Readable.fromWeb(file.stream()), {
      contentType: declared,
      contentLength: file.size,
    });
    await this.database.transaction(async (tx) => {
      const knex = await tx.client<Knex>();
      await knex('doc_files').insert({
        id,
        owner_type: '',
        owner_id: null,
        name: filename,
        content_type: declared,
        size: file.size,
        storage_key: storageKey,
        disk: this.storage.disk,
        category: category ?? null,
        created_by_id: uploaderId,
        created_at: new Date(),
      });
      if (log !== undefined) {
        await recordOperation(knex, log.actor, {
          docType: 'docFiles', docId: id, docNo: null,
          action: 'upload',
          changeSummary: { changed: [
            { field: 'name', changed: true },
            { field: 'size', after: file.size },
            { field: 'contentType', after: declared },
          ] },
          requestId: log.requestId,
          whitelist: OPLOG_FIELDS,
          sensitiveFields: OPLOG_SENSITIVE,
        });
      }
    });
    return {
      id, name: filename, contentType: declared, size: file.size,
      category: category ?? null,
    };
  }

  public async find(knex: Knex, id: string): Promise<DocFileRecord | undefined> {
    const row = await knex<DocFileRow>('doc_files').where({ id }).first();
    return row === undefined ? undefined : record(row);
  }

  public async filesOf(
    knex: Knex,
    ownerType: string,
    ownerId: string,
  ): Promise<readonly DocFileView[]> {
    const rows = await knex<DocFileRow>('doc_files')
      .where({ owner_type: ownerType, owner_id: ownerId })
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc');
    return rows.map(view);
  }

  /**
   * 绑定前的统一校验：已挂在本单据上的文件谁上传的都可以保留，别人的文件仍不能绑。
   * 先校验再解绑/落库：先解绑会把本单据上的文件变成「无主的别人的文件」，害得继任者保存不了。
   */
  private async assertBindable(
    knex: Knex,
    ownerType: string,
    ownerId: string,
    fileIds: readonly string[],
    uploaderId: string,
  ): Promise<void> {
    const seen = new Set<string>();
    for (const fileId of fileIds) {
      if (seen.has(fileId)) return fail('file-unavailable', fileId);
      seen.add(fileId);
      const row = await knex<DocFileRow>('doc_files').where({ id: fileId }).first();
      if (row === undefined) return fail('file-not-found', fileId);
      if (row.owner_type === ownerType && row.owner_id === ownerId) continue;
      if (row.created_by_id !== uploaderId || row.owner_id !== null) {
        return fail('file-unavailable', fileId);
      }
    }
  }

  public async bind(
    knex: Knex,
    ownerType: string,
    ownerId: string,
    fileIds: readonly string[] | undefined,
    uploaderId: string,
  ): Promise<void> {
    if (fileIds === undefined) return;
    if (fileIds.length > DOC_FILE_MAX_COUNT) return fail('file-too-many');
    await this.assertBindable(knex, ownerType, ownerId, fileIds, uploaderId);
    await knex('doc_files')
      .where({ owner_type: ownerType, owner_id: ownerId })
      .update({ owner_id: null });
    if (fileIds.length > 0) {
      await knex('doc_files')
        .whereIn('id', [...fileIds])
        .update({ owner_type: ownerType, owner_id: ownerId });
    }
  }

  public async bindAdded(
    knex: Knex,
    ownerType: string,
    ownerId: string,
    fileIds: readonly string[],
    uploaderId: string,
  ): Promise<void> {
    if (fileIds.length === 0) return;
    if (fileIds.length > DOC_FILE_MAX_COUNT) return fail('file-too-many');
    await this.assertBindable(knex, ownerType, ownerId, fileIds, uploaderId);
    await knex('doc_files')
      .whereIn('id', [...fileIds])
      .update({ owner_type: ownerType, owner_id: ownerId });
  }

  public async release(
    knex: Knex,
    ownerType: string,
    ownerId: string,
    fileIds: readonly string[],
  ): Promise<void> {
    if (fileIds.length === 0) return;
    await knex('doc_files')
      .where({ owner_type: ownerType, owner_id: ownerId })
      .whereIn('id', [...fileIds])
      .update({ owner_id: null });
  }

  public async syncCategory(
    knex: Knex,
    ownerType: string,
    ownerId: string,
    category: string,
    fileIds: readonly string[] | undefined,
    uploaderId: string,
  ): Promise<void> {
    if (fileIds === undefined) return;
    if (fileIds.length > DOC_FILE_MAX_COUNT) return fail('file-too-many');
    const seen = new Set<string>();
    for (const fileId of fileIds) {
      if (seen.has(fileId)) return fail('file-unavailable', fileId);
      seen.add(fileId);
      const row = await knex<DocFileRow>('doc_files').where({ id: fileId }).first();
      if (row === undefined) return fail('file-not-found', fileId);
      const sameOwner = row.owner_type === ownerType && row.owner_id === ownerId;
      if (sameOwner) {
        if (row.category !== category) return fail('file-unavailable', fileId);
        continue;
      }
      if (row.owner_id !== null || row.created_by_id !== uploaderId) {
        return fail('file-unavailable', fileId);
      }
      if (row.category !== null && row.category !== category) {
        return fail('file-unavailable', fileId);
      }
    }
    const release = knex('doc_files')
      .where({ owner_type: ownerType, owner_id: ownerId, category });
    if (fileIds.length === 0) {
      await release.update({ owner_id: null });
    } else {
      await release.whereNotIn('id', [...fileIds]).update({ owner_id: null });
      await knex('doc_files')
        .whereIn('id', [...fileIds])
        .update({ owner_type: ownerType, owner_id: ownerId, category });
    }
  }

  public async releaseCategory(
    knex: Knex,
    ownerType: string,
    ownerId: string,
    category: string,
  ): Promise<void> {
    await knex('doc_files')
      .where({ owner_type: ownerType, owner_id: ownerId, category })
      .update({ owner_id: null });
  }

  public async content(row: DocFileRecord): Promise<Readable> {
    // 行上的盘说了算：换盘之后旧文件仍从它写入时的盘读，不受当前配置影响。
    const disk = this.drive.use(row.disk);
    if (!(await disk.exists(row.storageKey))) return fail('file-not-found', row.id);
    return await disk.getStream(row.storageKey);
  }

}

/** 只描述本片用到的盘能力，避免把 any 带进业务代码。 */
interface DriveLike {
  use(name: string): {
    putStream(
      key: string,
      stream: Readable,
      options: { contentType: string; contentLength: number },
    ): Promise<unknown>;
    exists(key: string): Promise<boolean>;
    getStream(key: string): Promise<Readable>;
  };
}

type DriveManagerLike = DriveLike;

export const docFilesToken: ServiceToken<DocFiles> =
  createServiceToken<DocFiles>('app/doc-files');

export default class DocFilesProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.doc-files';

  public override register(): void {
    this.app.container.singleton(docFilesToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      const drive = this.app.container.resolve(driveManagerToken) as unknown as DriveManagerLike;
      const storage = this.app.config.get<FeedbackFilesConfig>('feedbackFiles');
      if (storage === undefined) {
        throw new Error('feedbackFiles config is not registered');
      }
      return new DatabaseDocFiles(database, drive, storage);
    });
  }
}
