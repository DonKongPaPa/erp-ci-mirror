import { type AuthEnv } from '@nocobase/app-plugin-authentication';
import { type AuthorizationEnv } from '@nocobase/app-plugin-authorization/server';
import {
  ApiError,
  getRequestId,
} from '@nocobase/app-server/router';
import type { Context } from 'hono';

import type { OperationActor } from './record-operation.js';

/** R-079 接入片共用：操作人只从会话取；同一请求的多条记录共用 requestId。 */
export interface OperationLogCall {
  readonly actor: OperationActor;
  readonly requestId: string;
}

export function operationLogCallOf(context: Context<AuthEnv & AuthorizationEnv>): OperationLogCall {
  const session = context.get('auth');
  const user = session?.user;
  if (user === undefined || user === null || String(user.id ?? '').length === 0) {
    throw new ApiError({
      status: 'UNAUTHENTICATED',
      reason: 'AUTHENTICATION_REQUIRED',
      domain: 'operationLogs',
      message: 'An authenticated user is required.',
    });
  }
  return {
    actor: {
      actorId: String(user.id),
      actorName: String(user.name ?? user.id),
    },
    requestId: context.req.header('Idempotency-Key') ?? getRequestId(context),
  };
}
