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

import { recordOperation } from '../helpers/record-operation.js';
import type { OperationLogCall } from '../helpers/operation-log-call.js';
import {
  type CreateWechatGroupInput,
  type UpdateWechatGroupInput,
  type WechatGroupChangeView,
  type WechatGroupListQueryInput,
  type WechatGroupView,
} from '../routes/wechat-group-schemas.js';
import { storedDateTime } from './quality-drafting.js';

/**
 * R-001 S1：群客户对应表与只追加的变更记录。
 *
 * - 对应表一条迁移一行；`channel` 固定 `wechat`，`status` 只有 active / disabled；
 *   没有删除入口，解绑走 `status=disabled`。
 * - 每一次新增、修改、停用都在同一个事务里写变更记录；停用与改字段一样写一行。
 * - 写端点同事务写一条 R-079 操作记录（docType `wechatGroups`）。
 * - 响应只回契约列出的列：对应表七列、变更记录五列；人员只出现内部标识，
 *   不出现姓名、邮箱、手机号或微信号。
 */
export const WECHAT_CHANNEL = 'wechat';
const UNIQUE_GROUP_CONSTRAINT = 'uq_fqc_wechat_groups_channel_group';

export type WechatGroupRuleCode = 'duplicate' | 'not-found';

export class WechatGroupRuleError extends Error {
  public constructor(
    readonly code: WechatGroupRuleCode,
    readonly detail?: string,
  ) {
    super(detail ?? `Wechat group rule violated: ${code}`);
    this.name = 'WechatGroupRuleError';
  }
}

interface StoredWechatGroup {
  readonly id: string;
  readonly channel: string;
  readonly groupExternalId: string;
  readonly customerName: string;
  readonly status: string;
  readonly note: string | null;
  readonly createdBy: string;
  readonly createdAt: string | Date;
  readonly updatedBy: string;
  readonly updatedAt: string | Date;
}

interface StoredWechatGroupChange {
  readonly id: string;
  readonly groupId: string;
  readonly field: string;
  readonly oldValue: string | null;
  readonly newValue: string | null;
  readonly changedBy: string;
  readonly changedAt: string | Date;
}

const timestampText = (value: string | Date): string =>
  value instanceof Date ? storedDateTime(value) : String(value);

const groupView = (row: StoredWechatGroup): WechatGroupView => ({
  id: row.id,
  groupExternalId: row.groupExternalId,
  customerName: row.customerName,
  status: row.status === 'disabled' ? 'disabled' : 'active',
  note: row.note ?? null,
  updatedBy: row.updatedBy,
  updatedAt: timestampText(row.updatedAt),
});

const changeView = (row: StoredWechatGroupChange): WechatGroupChangeView => ({
  field: row.field,
  oldValue: row.oldValue ?? null,
  newValue: row.newValue ?? null,
  changedBy: row.changedBy,
  changedAt: timestampText(row.changedAt),
});

/** 把 `(channel, groupExternalId)` 唯一约束的冲突识别出来；别的主键冲突仍按 500 处理。 */
function isDuplicateGroupError(error: unknown): boolean {
  if (!isUniqueConstraintViolation(error)) return false;
  let current = error as {
    constraint?: unknown;
    constraintName?: unknown;
    message?: unknown;
    cause?: unknown;
    originalError?: unknown;
  } | null;
  const visited = new Set<unknown>();
  while (
    current !== null &&
    typeof current === 'object' &&
    !visited.has(current)
  ) {
    visited.add(current);
    const name = current.constraint ?? current.constraintName;
    const message = typeof current.message === 'string' ? current.message : '';
    const matches =
      name === UNIQUE_GROUP_CONSTRAINT ||
      (/UNIQUE/i.test(message) &&
        /(?:fqcWechatGroups|fqc_wechat_groups)/i.test(message) &&
        /(?:channel|groupExternalId|group_external_id)/i.test(message));
    if (matches) return true;
    current = current.cause ?? current.originalError ?? null;
  }
  return false;
}

export interface WechatGroupsService {
  list(query: WechatGroupListQueryInput): Promise<readonly WechatGroupView[]>;
  changes(groupId: string): Promise<readonly WechatGroupChangeView[]>;
  create(
    input: CreateWechatGroupInput,
    op: OperationLogCall,
  ): Promise<WechatGroupView>;
  update(
    id: string,
    patch: UpdateWechatGroupInput,
    op: OperationLogCall,
  ): Promise<WechatGroupView>;
}

export const wechatGroupsToken: ServiceToken<WechatGroupsService> =
  createServiceToken<WechatGroupsService>('app.wechat-groups');

export class DatabaseWechatGroups implements WechatGroupsService {
  public constructor(private readonly database: DatabaseManager) {}

  public async list(
    query: WechatGroupListQueryInput,
  ): Promise<readonly WechatGroupView[]> {
    const rows = await this.database
      .connection()
      .repository<StoredWechatGroup>('fqcWechatGroups')
      .findMany({
        filter: (filter) => {
          const parts = [filter.string('channel').eq(WECHAT_CHANNEL)];
          if (query.status !== undefined) {
            parts.push(filter.string('status').eq(query.status));
          }
          if (query.groupExternalId !== undefined) {
            parts.push(
              filter.string('groupExternalId').eq(query.groupExternalId),
            );
          }
          return filter.and(parts);
        },
        sort: {
          kind: 'sort',
          version: 1,
          items: [
            { kind: 'field', path: ['updatedAt'], direction: 'desc' },
            { kind: 'field', path: ['id'], direction: 'asc' },
          ],
        },
      });
    return rows.map(groupView);
  }

  public async changes(
    groupId: string,
  ): Promise<readonly WechatGroupChangeView[]> {
    const group = await this.database
      .connection()
      .repository<StoredWechatGroup>('fqcWechatGroups')
      .findOne({ filter: { id: groupId } });
    if (group === undefined) {
      throw new WechatGroupRuleError('not-found', groupId);
    }
    const rows = await this.database
      .connection()
      .repository<StoredWechatGroupChange>('fqcWechatGroupChanges')
      .findMany({
        filter: (filter) => filter.string('groupId').eq(groupId),
        sort: {
          kind: 'sort',
          version: 1,
          items: [
            { kind: 'field', path: ['changedAt'], direction: 'desc' },
            { kind: 'field', path: ['id'], direction: 'desc' },
          ],
        },
      });
    return rows.map(changeView);
  }

  public async create(
    input: CreateWechatGroupInput,
    op: OperationLogCall,
  ): Promise<WechatGroupView> {
    const id = randomUUID();
    try {
      return await this.database.transaction(async (tx) => {
        const now = storedDateTime(new Date());
        const values = {
          id,
          channel: WECHAT_CHANNEL,
          groupExternalId: input.groupExternalId,
          customerName: input.customerName,
          status: 'active',
          note: input.note ?? null,
          createdBy: op.actor.actorId,
          createdAt: now,
          updatedBy: op.actor.actorId,
          updatedAt: now,
        };
        const { record } = await tx
          .repository<StoredWechatGroup>('fqcWechatGroups')
          .createOne({ values } as never);
        // 新增写一行变更记录：field 记 created，旧值为空，新值记登记时的客户名。
        await tx
          .repository<StoredWechatGroupChange>('fqcWechatGroupChanges')
          .createMany({
            values: [
              {
                id: randomUUID(),
                groupId: id,
                field: 'created',
                oldValue: null,
                newValue: input.customerName,
                changedBy: op.actor.actorId,
                changedAt: now,
              },
            ] as never,
          });
        await recordOperation(await tx.client<Knex>(), op.actor, {
          docType: 'wechatGroups',
          docId: id,
          docNo: input.groupExternalId,
          action: 'create',
          changeSummary: {
            changed: [
              { field: 'channel', after: WECHAT_CHANNEL },
              { field: 'groupExternalId', after: input.groupExternalId },
              { field: 'customerName', after: input.customerName },
              { field: 'status', after: 'active' },
              ...(input.note === undefined || input.note === null
                ? []
                : [{ field: 'note', after: input.note }]),
            ],
          },
          requestId: op.requestId,
          whitelist: [
            'channel',
            'groupExternalId',
            'customerName',
            'status',
            'note',
          ],
          sensitiveFields: [],
        });
        return groupView(record);
      });
    } catch (error) {
      if (error instanceof WechatGroupRuleError) throw error;
      if (isDuplicateGroupError(error)) {
        throw new WechatGroupRuleError('duplicate', input.groupExternalId);
      }
      throw error;
    }
  }

  public async update(
    id: string,
    patch: UpdateWechatGroupInput,
    op: OperationLogCall,
  ): Promise<WechatGroupView> {
    return await this.database.transaction(async (tx) => {
      const repo = tx.repository<StoredWechatGroup>('fqcWechatGroups');
      const row = await repo.findOne({ filter: { id } });
      if (row === undefined || row.channel !== WECHAT_CHANNEL) {
        throw new WechatGroupRuleError('not-found', id);
      }

      const changed: Array<{
        readonly field: 'customerName' | 'note' | 'status';
        readonly oldValue: string | null;
        readonly newValue: string | null;
      }> = [];
      const values: Record<string, unknown> = {};

      if (
        patch.customerName !== undefined &&
        patch.customerName !== row.customerName
      ) {
        changed.push({
          field: 'customerName',
          oldValue: row.customerName,
          newValue: patch.customerName,
        });
        values.customerName = patch.customerName;
      }
      const nextNote =
        patch.note === undefined
          ? undefined
          : patch.note === null
            ? null
            : patch.note;
      if (nextNote !== undefined && nextNote !== (row.note ?? null)) {
        changed.push({
          field: 'note',
          oldValue: row.note ?? null,
          newValue: nextNote,
        });
        values.note = nextNote;
      }
      if (patch.status !== undefined && patch.status !== row.status) {
        changed.push({
          field: 'status',
          oldValue: row.status,
          newValue: patch.status,
        });
        values.status = patch.status;
      }

      if (changed.length === 0) {
        return groupView(row);
      }

      const now = storedDateTime(new Date());
      const { record } = await repo.updateOne({
        filter: { id },
        values: {
          ...values,
          updatedBy: op.actor.actorId,
          updatedAt: now,
        } as never,
      });
      await tx
        .repository<StoredWechatGroupChange>('fqcWechatGroupChanges')
        .createMany({
          values: changed.map((entry) => ({
            id: randomUUID(),
            groupId: id,
            field: entry.field,
            oldValue: entry.oldValue,
            newValue: entry.newValue,
            changedBy: op.actor.actorId,
            changedAt: now,
          })) as never,
        });
      await recordOperation(await tx.client<Knex>(), op.actor, {
        docType: 'wechatGroups',
        docId: id,
        docNo: row.groupExternalId,
        action: 'update',
        changeSummary: {
          changed: changed.map((entry) => ({
            field: entry.field,
            before: entry.oldValue,
            after: entry.newValue,
          })),
        },
        requestId: op.requestId,
        whitelist: ['customerName', 'note', 'status'],
        sensitiveFields: [],
      });
      return groupView(record);
    });
  }
}

export default class WechatGroupsProvider extends ServiceProvider<Application> {
  public readonly name = 'app.wechat-groups';

  public override register(): void {
    this.app.container.singleton(wechatGroupsToken, () => {
      const database = this.app.container.resolve(databaseManagerToken);
      return new DatabaseWechatGroups(database);
    });
  }
}
