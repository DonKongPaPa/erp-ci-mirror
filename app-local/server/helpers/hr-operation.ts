import type { DatabaseConnection } from '@nocobase/db';
import type { Knex } from 'knex';

import { recordOperation } from './record-operation.js';

/**
 * R-079 人事接入批次共用的操作人形状。
 *
 * HTTP 路由传 `{ id, name, requestId }`：姓名由会话快照带来，请求标识取
 * `Idempotency-Key`（没有就取框架的 `getRequestId(context)`）。服务到服务的内部调用
 * 与既有单测仍只传 id 字符串 —— 那种调用不记操作记录（一次请求只留一行，员工建/离职
 * 联动的部门成员写入不另起一行）。
 */
export interface HrOperationActor {
  readonly id: string;
  readonly name?: string;
  readonly requestId?: string;
}

export type HrActorInput = string | HrOperationActor;

export interface HrOperationInput {
  readonly docType: string;
  readonly docId: string;
  readonly docNo?: string | null;
  readonly action: string;
  readonly whitelist: readonly string[];
  readonly sensitiveFields: readonly string[];
  readonly changeSummary?: {
    readonly changed: readonly {
      readonly field: string;
      readonly before?: unknown;
      readonly after?: unknown;
      readonly changed?: true;
    }[];
  } | null;
  readonly reason?: string | null;
}

export function actorIdOf(actor: HrActorInput): string {
  return typeof actor === 'string' ? actor : actor.id;
}

function operationOf(
  actor: HrActorInput,
): { readonly actorId: string; readonly actorName: string; readonly requestId: string } | undefined {
  if (typeof actor === 'string') return undefined;
  if (actor.requestId === undefined || actor.requestId.length === 0) return undefined;
  return {
    actorId: actor.id,
    actorName: actor.name ?? actor.id,
    requestId: actor.requestId,
  };
}

/**
 * 在业务写入用的同一条事务连接上追加一行；业务提交失败时这行一起回滚。
 * 内部调用（只给 id 字符串）不记：避免一次请求里的联动写入多出记录行。
 */
export async function appendHrOperation(
  tx: DatabaseConnection,
  actor: HrActorInput,
  input: HrOperationInput,
): Promise<void> {
  const operation = operationOf(actor);
  if (operation === undefined) return;
  await recordOperation(await tx.client<Knex>(), operation, {
    docType: input.docType,
    docId: input.docId,
    docNo: input.docNo ?? null,
    action: input.action,
    changeSummary: input.changeSummary ?? null,
    reason: input.reason ?? null,
    requestId: operation.requestId,
    whitelist: input.whitelist,
    sensitiveFields: input.sensitiveFields,
  });
}
