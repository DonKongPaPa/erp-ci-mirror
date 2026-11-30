import type { Application } from '@nocobase/app-server/application';
import {
  databaseManagerToken,
  type DatabaseManager,
  type RepositoryPolicy,
} from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';
import type { Knex } from 'knex';

import type { OperationLogDocType } from '../operation-logs-resources.js';

/**
 * R-079 两个读端点的查询服务。只查 operation_logs，先授权（在路由上做）后读内容；
 * 返回形状就是设计的 OperationLog，只有那些键，没有邮箱、手机、部门、IP、设备。
 *
 * 单据详情入口用「该单据详情端点同一套」判定：把授权决策里的数据库范围绑到该单据的
 * 仓储上再查这一行，查不到就是范围外或不存在的单，统一回 404。
 */
export interface OperationLogView {
  readonly id: string;
  readonly at: string;
  readonly actor: { readonly actorId: string; readonly actorName: string };
  readonly docType: string;
  readonly docId: string | null;
  readonly docNo: string | null;
  readonly action: string;
  readonly changeSummary: unknown;
  readonly reason: string | null;
  readonly requestId: string;
}

export interface OperationLogPage {
  readonly items: readonly OperationLogView[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface OperationLogQuery {
  readonly actorId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly docType?: string;
  readonly action?: string;
}

interface LogRow {
  id: string;
  at: string | Date;
  actor_id: string;
  actor_name: string;
  doc_type: string;
  doc_id: string | null;
  doc_no: string | null;
  action: string;
  change_summary: string | null;
  reason: string | null;
  request_id: string;
}

function viewOf(row: LogRow): OperationLogView {
  let changeSummary: unknown = null;
  if (row.change_summary !== null) {
    try {
      changeSummary = JSON.parse(row.change_summary);
    } catch {
      changeSummary = null;
    }
  }
  return {
    id: row.id,
    at: new Date(row.at).toISOString(),
    actor: { actorId: row.actor_id, actorName: row.actor_name },
    docType: row.doc_type,
    docId: row.doc_id,
    docNo: row.doc_no,
    action: row.action,
    changeSummary,
    reason: row.reason,
    requestId: row.request_id,
  };
}

export interface OperationLogService {
  /** 单据不在或不在记录范围里 → undefined；路由据此回该单据自己的 404。 */
  doc(
    config: OperationLogDocType,
    docId: string,
    policy: RepositoryPolicy | undefined,
    page: number,
    pageSize: number,
  ): Promise<OperationLogPage | undefined>;
  /**
   * 专门映射已判过可见性时，只按 docType + docId 取日志；
   * legacyDocType 存在时把同 id 的旧类型行一并读回（新档案详情读旧 partners 行）。
   */
  logsOf(
    docType: string,
    docId: string,
    page: number,
    pageSize: number,
    legacyDocType?: string,
  ): Promise<OperationLogPage>;
  query(query: OperationLogQuery, page: number, pageSize: number): Promise<OperationLogPage>;
}

export class DatabaseOperationLogService implements OperationLogService {
  public constructor(private readonly database: DatabaseManager) {}

  public async doc(
    config: OperationLogDocType,
    docId: string,
    policy: RepositoryPolicy | undefined,
    page: number,
    pageSize: number,
  ): Promise<OperationLogPage | undefined> {
    const connection = this.database.connection();
    const knex = await connection.client<Knex>();
    let exists: boolean;
    if (config.useRecordAccess) {
      // 有「仅本人」等范围键的单据：与它自己的详情端点一样，把决策里的范围绑到仓储。
      const repository = connection.repository<{ id: string }>(config.collection);
      const row = policy === undefined
        ? await repository.findOne({ filter: { id: docId } })
        : await repository.withPolicy(policy).findOne({ filter: { id: docId } });
      exists = typeof row?.id === 'string';
    } else {
      // 没有记录范围键的单据：详情端点就是按 id 直查，这里同样直查，范围外不存在。
      // 一类单据横跨多张表时逐张查，命中任意一张算存在。
      exists = false;
      for (const table of config.tables ?? [config.table]) {
        const row = await knex<{ id: string }>(table).where({ id: docId }).first();
        if (typeof row?.id === 'string') {
          exists = true;
          break;
        }
      }
    }
    if (!exists) return undefined;
    return await this.logsOf(config.docType, docId, page, pageSize, config.legacyDocType);
  }

  public async logsOf(
    docType: string,
    docId: string,
    page: number,
    pageSize: number,
    legacyDocType?: string,
  ): Promise<OperationLogPage> {
    const knex = await this.database.connection().client<Knex>();
    // 只读合并：迁移前的 partners 行不改 doc_type，按同 id 跟新档案行一起排序分页。
    const docTypes = legacyDocType === undefined ? [docType] : [docType, legacyDocType];
    const base = knex<LogRow>('operation_logs')
      .where({ doc_id: docId })
      .whereIn('doc_type', docTypes);
    return await this.pageOf(base, page, pageSize);
  }

  public async query(
    query: OperationLogQuery,
    page: number,
    pageSize: number,
  ): Promise<OperationLogPage> {
    const knex = await this.database.connection().client<Knex>();
    let base = knex<LogRow>('operation_logs').whereRaw('1 = 1');
    if (query.actorId !== undefined) base = base.where('actor_id', query.actorId);
    if (query.docType !== undefined) base = base.where('doc_type', query.docType);
    if (query.action !== undefined) base = base.where('action', query.action);
    if (query.from !== undefined) base = base.where('at', '>=', query.from);
    if (query.to !== undefined) base = base.where('at', '<=', query.to);
    return await this.pageOf(base, page, pageSize);
  }

  private async pageOf(
    base: Knex.QueryBuilder,
    page: number,
    pageSize: number,
  ): Promise<OperationLogPage> {
    const countRow = (await base
      .clone()
      .clearSelect()
      .count<{ count: string | number }[]>({ count: '*' })
      .first()) as { count?: string | number } | undefined;
    const total = Number(countRow?.count ?? 0);
    const rows = (await base
      .clone()
      .orderBy('at', 'desc')
      .orderBy('id', 'desc')
      .limit(pageSize)
      .offset((page - 1) * pageSize)) as LogRow[];
    return {
      items: rows.map((row) => viewOf(row)),
      total,
      page,
      pageSize,
    };
  }
}

export const operationLogServiceToken: ServiceToken<OperationLogService> =
  createServiceToken<OperationLogService>('app/operation-logs');

export default class OperationLogProvider extends ServiceProvider<Application> {
  public readonly name: string = 'app.operation-logs';

  public override register(): void {
    this.app.container.singleton(operationLogServiceToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      return new DatabaseOperationLogService(database);
    });
  }
}
