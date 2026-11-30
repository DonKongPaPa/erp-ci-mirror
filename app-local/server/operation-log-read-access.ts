import type { AuthEnv } from '@nocobase/app-plugin-authentication';
import type { AuthorizationEnv } from '@nocobase/app-plugin-authorization/server';
import type { AuthorizationDecision, CompositeResourceConditions } from '@nocobase/authorization/core';
import { type DatabaseManager, type RepositoryPolicy } from '@nocobase/db';
import type { Context } from 'hono';
import type { Knex } from 'knex';

import {
  OPERATION_LOG_DOC_TYPES,
  type OperationLogDocType,
} from './operation-logs-resources.js';

type AccessContext = Context<AuthEnv & AuthorizationEnv>;

/**
 * 「谁可以读这张单据的操作记录」只在这里判定：路由只管把结论翻译成 403 / 404，
 * 服务只管按结论取日志。普通单据先按自己的读动作授权，再取同一次决策里的记录范围；
 * 审批与往来单位不能套单一 view 的形状，各有一条专门分支。
 *
 * 范围只许收窄：审批要求两把「仅本人」范围键真正收窄，拿不到就 404；
 * 所有 404 响应都不含单据是否存在的信息，也不含记录内容。
 */
export type DocReadAccess =
  | { readonly verdict: 'forbidden' }
  | { readonly verdict: 'not-found' }
  | {
      readonly verdict: 'allowed';
      readonly config: OperationLogDocType;
      readonly policy: RepositoryPolicy | undefined;
      /** 专门分支已经在判定里查过这张单，路由不必再做存在性检查。 */
      readonly existenceChecked: boolean;
    };

const forbidden = (): DocReadAccess => ({ verdict: 'forbidden' });
const notFound = (): DocReadAccess => ({ verdict: 'not-found' });
const allowed = (
  config: OperationLogDocType,
  policy: RepositoryPolicy | undefined,
  existenceChecked: boolean,
): DocReadAccess => ({ verdict: 'allowed', config, policy, existenceChecked });

function policyOf(decision: AuthorizationDecision, collection: string): RepositoryPolicy | undefined {
  const conditions = decision.conditions as CompositeResourceConditions | undefined;
  const database = conditions?.database as Readonly<Record<string, RepositoryPolicy | false>> | undefined;
  const policy = database?.[collection];
  return policy === undefined || policy === false ? undefined : policy;
}

/** 审批的两把范围键必须是「仅本人」：决策里读范围是全放行时不当作有范围。 */
function narrowPolicy(decision: AuthorizationDecision, collection: string): RepositoryPolicy | undefined {
  const policy = policyOf(decision, collection);
  if (policy === undefined || policy.read === true || policy.read === false || policy.read.scope === true) {
    return undefined;
  }
  return policy;
}

async function authorize(
  context: AccessContext,
  resource: string,
  action: string,
): Promise<AuthorizationDecision> {
  return await context.get('authz').authorize({
    resource: { type: 'composite', id: resource },
    action,
  });
}

export async function resolveDocReadAccess(
  context: AccessContext,
  docType: string,
  docId: string,
  database: DatabaseManager,
): Promise<DocReadAccess> {
  const config = OPERATION_LOG_DOC_TYPES[docType];
  if (config === undefined) return notFound();

  // 审批：申请人（approvals + applicantOwn）∪ 任一轮审批人（approvalRecords + assigneeOwn）。
  // 与 /approvals/mine、/approvals/tasks 同两张表、同两把范围键；两者都不命中 → 404。
  if (config.readMapping === 'approval') {
    // 不受限的账号（管理员）天然可读所有单据：范围键是为收窄而设，root 没有范围键，
    // 不能反过来把没有范围键当作「不是申请人也不是审批人」而 404。
    // 与 reports.ts 同一取法；业务角色仍须走下面两把「仅本人」范围键。
    const unrestricted = (await context.get('authz').snapshot()).unrestricted;
    if (unrestricted) return allowed(config, undefined, true);

    const submit = await authorize(context, 'approval', 'submit');
    const applicantPolicy = narrowPolicy(submit, 'approvals');
    if (applicantPolicy !== undefined) {
      const row = await database.connection()
        .repository<{ id: string }>('approvals')
        .withPolicy(applicantPolicy)
        .findOne({ filter: { id: docId } });
      if (row !== undefined && row !== null) return allowed(config, undefined, true);
    }
    const review = await authorize(context, 'approval', 'review');
    const assigneePolicy = narrowPolicy(review, 'approvalRecords');
    if (assigneePolicy !== undefined) {
      // approvalRecords 没有 approvalId，和 /approvals/tasks 一样先取本人可见的审批记录，
      // 再经 approvalRounds 找到它属于哪张审批单；任一轮命中即放行。
      const records = await database.connection()
        .repository<{ id: string; roundId: string }>('approvalRecords')
        .withPolicy(assigneePolicy)
        .findMany({});
      const roundIds = records.map((row) => String(row.roundId ?? ''));
      if (roundIds.length > 0) {
        const rounds = await database.connection()
          .repository<{ id: string; approvalId: string }>('approvalRounds')
          .findMany({
            filter: (filter) =>
              filter.or(roundIds.map((id) => filter.string('id').eq(id))),
          });
        if (rounds.some((round) => String(round.approvalId ?? '') === docId)) {
          return allowed(config, undefined, true);
        }
      }
    }
    return notFound();
  }

  // 往来单位：先看这个 id 落在客户档案还是供应商档案里，再按对应动作的记录范围判。
  // 没有对应查看动作、或范围外 → 404，不透露这条往来单位是否存在。
  if (config.readMapping === 'partners') {
    // 先读记录的类别再 authorize（与 /partners/:id 的判定顺序一致）：
    // 查库只为了取「在哪张档案表里」，响应仍不含记录内容；没有对应查看动作一律 404。
    // R-096 拆表后旧 partners 冻结，新建单位只写 customers / suppliers；不能再读旧表的标志位。
    const knex = await database.connection().client<Knex>();
    const [customer, supplier] = await Promise.all([
      knex<{ id: string }>('customers').select('id').where({ id: docId }).first(),
      knex<{ id: string }>('suppliers').select('id').where({ id: docId }).first(),
    ]);
    if (customer === undefined && supplier === undefined) return notFound();
    const resources: string[] = [];
    if (customer !== undefined) resources.push('customers');
    if (supplier !== undefined) resources.push('suppliers');
    for (const resource of resources) {
      const decision = await authorize(context, resource, 'view');
      if (decision.effect !== 'deny') return allowed(config, undefined, true);
    }
    return notFound();
  }

  const decision = await authorize(context, config.resource, config.action);
  if (decision.effect === 'deny') return forbidden();
  return allowed(config, policyOf(decision, config.collection), false);
}
