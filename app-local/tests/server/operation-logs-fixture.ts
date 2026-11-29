// @vitest-environment node
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { authenticationToken } from '@nocobase/app-plugin-authentication';
import type { Application } from '@nocobase/app-server/application';
import {
  defineStandaloneServer,
  type StandaloneServerOptions,
} from '@nocobase/app-server/node';
import {
  resolveAppRuntime,
  startApplicationInScope,
} from '@nocobase/app-server/runtime';
import { ApiError, defineApiRoutes } from '@nocobase/app-server/router';
import { databaseManagerToken } from '@nocobase/db';
import { Hono } from 'hono';
import type { Knex } from 'knex';

import { createApp } from '../../server/app.js';
import {
  OperationLogRuleError,
  recordOperation,
} from '../../server/helpers/record-operation.js';
import appRuntime from '../../server/runtime.js';

/**
 * R-079 只为验证助手而接的测试端点，不进生产，也不进登记表。
 *
 * 它在一条事务里先写一张真实业务表（mutation_receipts）再调 recordOperation：
 * 成功时两行一起落库；body.fail 时让业务写入在提交前抛错，证明日志一起回滚。
 * 调用方就算传了 actorId / actorName 也被忽略 —— 操作人只从会话取。
 */
interface VerifyBody {
  readonly docType?: string;
  readonly docId?: string | null;
  readonly docNo?: string | null;
  readonly action?: string;
  readonly reason?: string | null;
  readonly requestId?: string;
  readonly whitelist?: readonly string[];
  readonly sensitiveFields?: readonly string[];
  readonly changeSummary?: {
    readonly changed: readonly {
      readonly field: string;
      readonly before?: unknown;
      readonly after?: unknown;
    }[];
  } | null;
  readonly fail?: boolean;
}

const verifyRoutes = defineApiRoutes((app: Application) => {
  const router = new Hono();
  const auth = app.container.resolve(authenticationToken);
  router.use('/oplog-verify', auth.required());
  router.use('/oplog-verify/*', auth.required());

  router.post('/oplog-verify/write', async (context) => {
    const body = (await context.req.json()) as VerifyBody;
    const session = context.get('auth');
    if (!session) {
      throw new ApiError({
        status: 'UNAUTHENTICATED', reason: 'AUTHENTICATION_REQUIRED',
        domain: 'operationLogs', message: 'An authenticated user is required.',
      });
    }
    const actor = {
      actorId: String(session.user.id),
      actorName: String(session.user.name ?? session.user.id),
    };
    const database = app.container.resolve(databaseManagerToken);
    try {
      await database.transaction(async (tx) => {
        const knex = await tx.client<Knex>();
        await knex('mutation_receipts').insert({
          id: randomUUID(),
          digest: randomUUID(),
          expires_at: new Date().toISOString(),
        });
        await recordOperation(knex, actor, {
          docType: body.docType ?? 'items',
          docId: body.docId ?? null,
          docNo: body.docNo ?? null,
          action: body.action ?? 'create',
          changeSummary: body.changeSummary ?? null,
          reason: body.reason ?? null,
          requestId: body.requestId ?? randomUUID(),
          whitelist: body.whitelist ?? [],
          sensitiveFields: body.sensitiveFields ?? [],
        });
        if (body.fail === true) throw new Error('simulated business failure');
      });
    } catch (error) {
      if (error instanceof OperationLogRuleError) {
        throw new ApiError({
          status: 'INVALID_ARGUMENT',
          reason: 'OPLOG_REASON_REQUIRED',
          domain: 'operationLogs',
          message: error.message,
        });
      }
      throw error;
    }
    return context.json({ ok: true }, 201);
  });

  return new Hono().route('/', router);
});

const verifyRuntime = {
  ...appRuntime,
  routes: [...appRuntime.routes, verifyRoutes],
};

const standalone = defineStandaloneServer({
  rootDir: path.resolve(import.meta.dirname, '../..'),
  appRuntime: verifyRuntime,
  createServer: async (scope) => {
    const runtime = await resolveAppRuntime(verifyRuntime, scope);
    const app = createApp(runtime);
    return await startApplicationInScope(scope, app);
  },
});

export const createVerifyServer: (
  options?: StandaloneServerOptions,
) => Promise<Awaited<ReturnType<typeof standalone.create>>> = standalone.create;
