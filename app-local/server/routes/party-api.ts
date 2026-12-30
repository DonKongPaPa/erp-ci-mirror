import type { AuthorizationEnv } from '@nocobase/app-plugin-authorization/server';
import type { Context } from 'hono';
import type { AuthEnv } from '@nocobase/app-plugin-authentication';
import { AuthorizationDeniedError } from '@nocobase/authorization/core';
import {
  ApiError,
  getRequestId,
  resolver,
  type ApiErrorStatus,
} from '@nocobase/app-server/router';
import type { Translator } from '@nocobase/i18n/server';

import {
  PartyRuleError,
  type PartyRuleCode,
} from '../providers/party-profiles.js';

/** 两组端点共用的规则码 → 框架状态与 reason 前缀。 */
const RULE_STATUS: Readonly<
  Record<PartyRuleCode, { readonly status: ApiErrorStatus; readonly httpStatus?: 422 }>
> = {
  'invalid-name': { status: 'INVALID_ARGUMENT' },
  'not-found': { status: 'NOT_FOUND' },
  'entity-not-found': { status: 'NOT_FOUND' },
  'entity-conflict': { status: 'ALREADY_EXISTS' },
  'invalid-update': { status: 'INVALID_ARGUMENT' },
  'contact-not-found': { status: 'NOT_FOUND' },
  'address-not-found': { status: 'NOT_FOUND' },
  'dict-code-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'person-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'custom-fields-too-many': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  // R-015 第三批：customFields 不是 {name,value} 数组时 422，由服务层逐项判形状。
  'custom-field-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'file-invalid': { status: 'FAILED_PRECONDITION', httpStatus: 422 },
  'entity-args-conflict': { status: 'INVALID_ARGUMENT' },
};

export type PartyDomain = 'customers' | 'suppliers';
type PartyContext = Context<AuthEnv & AuthorizationEnv>;

const camelOf = (code: PartyRuleCode): string =>
  code.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase());

/** 规则码前缀用单数：customers → CUSTOMER_…，suppliers → SUPPLIER_…。 */
const reasonOf = (domain: PartyDomain, code: PartyRuleCode): string =>
  `${domain === 'customers' ? 'CUSTOMER' : 'SUPPLIER'}_${code.replaceAll('-', '_').toUpperCase()}`;

export const objectResponse = (
  schema: Parameters<typeof resolver>[0],
  description: string,
) => ({
  description,
  content: { 'application/json': { schema: resolver(schema) } },
});

/** 客户与供应商资源上的动作；financeLedgerView 与 viewContacts 只有客户有。 */
export type PartyAction =
  | 'view'
  | 'create'
  | 'update'
  | 'options'
  | 'financeLedgerView'
  | 'viewContacts';

/** 客户读模式：view 拿全份，只持 viewContacts 时拿裁剪后的联系方式。 */
export type CustomerReadMode = 'full' | 'contacts';

/**
 * 授权只问本侧资源；没有动作的人 403，回包不含内容。
 *
 * `fallback` 只给窄端点用：`/customers/options`、`/suppliers/options` 按
 * `view` 或 `options` 任一放行。老角色仍只持 `view`，仓管只持 `options`
 * （只回摘要三列），两条路径互不扩权。
 */
export async function authorizeParty(
  context: PartyContext,
  domain: PartyDomain,
  action: PartyAction,
  fallback?: PartyAction,
): Promise<void> {
  const decide = (wanted: PartyAction) =>
    context.get('authz').authorize({
      resource: { type: 'composite', id: domain },
      action: wanted,
    });
  const decision = await decide(action);
  if (decision.effect !== 'deny') return;
  if (fallback !== undefined) {
    const alternate = await decide(fallback);
    if (alternate.effect !== 'deny') return;
    throw new AuthorizationDeniedError(alternate);
  }
  throw new AuthorizationDeniedError(decision);
}


/**
 * R-028 售后加片：客户列表与详情共用的读授权。
 *
 * 先问 customers.view：放行就是全份（老角色不变）；被拒再问 customers.viewContacts：
 * 放行就是只读联系方式的窄模式；两把都被拒时按 view 的拒绝抛出，保持原来的 403。
 */
export async function authorizeCustomerRead(
  context: PartyContext,
): Promise<CustomerReadMode> {
  const authz = context.get('authz');
  const view = await authz.authorize({
    resource: { type: 'composite', id: 'customers' },
    action: 'view',
  });
  if (view.effect !== 'deny') return 'full';
  const contacts = await authz.authorize({
    resource: { type: 'composite', id: 'customers' },
    action: 'viewContacts',
  });
  if (contacts.effect !== 'deny') return 'contacts';
  throw new AuthorizationDeniedError(view);
}

/** 规则码翻成 404 / 409 / 422，带本地化文案；不是 PartyRuleError 的原样抛。 */
export function partyApiError(
  domain: PartyDomain,
  error: unknown,
  translate: Translator,
  locale: string,
): ApiError {
  if (!(error instanceof PartyRuleError)) throw error;
  const rule = RULE_STATUS[error.code];
  return new ApiError({
    status: rule.status,
    reason: reasonOf(domain, error.code),
    domain,
    message: error.message,
    localizedMessage: {
      locale,
      message: translate(`${domain}.errors.${camelOf(error.code)}`, {
        reason: error.detail ?? '',
        defaultValue: error.message,
      }),
    },
    metadata: error.detail === undefined ? undefined : { reason: error.detail },
    ...(rule.httpStatus === undefined ? {} : { httpStatus: rule.httpStatus }),
    cause: error,
  });
}

/** 记录不存在：404，不透露这个 id 在另一张档案表里是否存在。 */
export function missingParty(domain: PartyDomain): ApiError {
  return new ApiError({
    status: 'NOT_FOUND',
    reason: reasonOf(domain, 'not-found'),
    domain,
    message: `The ${domain === 'customers' ? 'customer' : 'supplier'} does not exist.`,
  });
}

/** R-079：操作人来自会话；requestId 优先幂等键，缺失取框架请求标识。 */
export function operationOf(context: PartyContext): {
  readonly actor: { readonly actorId: string; readonly actorName: string };
  readonly requestId: string;
} {
  const session = context.get('auth');
  const actorId = String(session?.user?.id ?? '');
  return {
    actor: { actorId, actorName: String(session?.user?.name ?? actorId) },
    requestId: context.req.header('Idempotency-Key') ?? getRequestId(context),
  };
}
