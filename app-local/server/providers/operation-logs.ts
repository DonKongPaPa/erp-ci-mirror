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

import { WRITE_ENDPOINT_REGISTRY } from '../operation-log-registry.js';
import {
  OPERATION_LOG_DOC_TYPES,
  type OperationLogDocType,
} from '../operation-logs-resources.js';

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
  readonly q?: string;
  readonly order?: 'asc' | 'desc';
}

export interface OperationLogOptions {
  readonly docTypes: readonly string[];
  readonly actions: readonly string[];
}

/**
 * 时间筛选值的换算：`YYYY-MM-DD` 按 Asia/Shanghai 自然日（与 party-profiles 的日界同一写法）
 * 取当天 00:00:00 与次日 00:00:00 前 1 毫秒；带时区偏移、精确到秒的 ISO 时刻止点含该秒全部
 * 记录（+999 毫秒）。格式不对返回 undefined。
 */
const DAY_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/u;
const ISO_SECOND =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(Z|[+-]\d{2}:?\d{2})$/u;

function validUtcDay(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

export interface OperationLogTimeBound {
  readonly startMs: number;
  readonly endMs: number;
}

export function parseOperationLogTimeBound(
  value: string,
): OperationLogTimeBound | undefined {
  const day = DAY_ONLY.exec(value);
  if (day) {
    const year = Number(day[1]);
    const month = Number(day[2]);
    const date = Number(day[3]);
    if (!validUtcDay(year, month, date)) return undefined;
    const startMs = Date.parse(`${value}T00:00:00+08:00`);
    if (Number.isNaN(startMs)) return undefined;
    return { startMs, endMs: startMs + 86_400_000 - 1 };
  }
  const instant = ISO_SECOND.exec(value);
  if (!instant) return undefined;
  const year = Number(instant[1]);
  const month = Number(instant[2]);
  const dayOfMonth = Number(instant[3]);
  const hour = Number(instant[4]);
  const minute = Number(instant[5]);
  const second = Number(instant[6]);
  if (
    !validUtcDay(year, month, dayOfMonth) ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  )
    return undefined;
  const startMs = Date.parse(value);
  if (Number.isNaN(startMs)) return undefined;
  return { startMs, endMs: startMs + 999 };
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
  options(): OperationLogOptions;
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

  public options(): OperationLogOptions {
    return {
      docTypes: Object.keys(OPERATION_LOG_DOC_TYPES).sort(),
      actions: [...new Set(WRITE_ENDPOINT_REGISTRY.map((row) => row.action))].sort(),
    };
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
    if (query.from !== undefined) {
      const bound = parseOperationLogTimeBound(query.from);
      if (bound !== undefined)
        base = base.where('at', '>=', new Date(bound.startMs).toISOString());
    }
    if (query.to !== undefined) {
      const bound = parseOperationLogTimeBound(query.to);
      if (bound !== undefined)
        base = base.where('at', '<=', new Date(bound.endMs).toISOString());
    }
    const q = query.q?.trim() ?? '';
    if (q !== '') {
      const needle = q.toLowerCase();
      base = base.where((builder) => {
        builder
          .whereRaw("STRPOS(LOWER(COALESCE(doc_no, '')), ?) > 0", [needle])
          .orWhereRaw("STRPOS(LOWER(COALESCE(reason, '')), ?) > 0", [needle])
          .orWhereRaw("STRPOS(LOWER(COALESCE(actor_name, '')), ?) > 0", [needle]);
      });
    }
    return await this.pageOf(base, page, pageSize, query.order ?? 'desc');
  }

  private async pageOf(
    base: Knex.QueryBuilder,
    page: number,
    pageSize: number,
    order: 'asc' | 'desc' = 'desc',
  ): Promise<OperationLogPage> {
    const countRow = (await base
      .clone()
      .clearSelect()
      .count<{ count: string | number }[]>({ count: '*' })
      .first()) as { count?: string | number } | undefined;
    const total = Number(countRow?.count ?? 0);
    const rows = (await base
      .clone()
      .orderBy('at', order)
      .orderBy('id', order)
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
