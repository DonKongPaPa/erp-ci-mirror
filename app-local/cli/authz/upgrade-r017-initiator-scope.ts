import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import {
  purchaseRequestPageGrant,
} from '../../database/main/seeds/202611280012_seed_purchase_request_page_grants.ts';
import { staffPurchaseRequestGrant } from '../../database/main/seeds/202611280007_seed_purchase_request_grants.ts';
import { staffShortageGrant } from '../../database/main/seeds/202611280033_seed_material_shortage_grants.ts';
import {
  grantPurchaseShortageConvert,
  purchaseShortageConvertGrant,
  revokeInitiatorGrants,
  type InitiatorScopeRevokeReport,
  type InitiatorScopeRevokeResult,
} from '../../database/main/seeds/202611300001_seed_initiator_scope_revocation.ts';

/**
 * 已有环境没跑种子时：`pnpm nocobase authz upgrade-r017-initiator-scope`。
 *
 * staff：撤 purchaseRequests 写动作（保留 view 看自己旧单）、materialShortages.convert
 * 与 purchaseRequests 页面 access；purchase：只补 materialShortages.convert 一条
 * （用户 2026-11-30 裁决：采购物料由计划与采购发起，这是收窄不是放宽）。
 * 不建角色、不补用户指派、不动其它角色；幂等、带 revision，声明对不上整条跳过、冲突不写。
 * 与种子共用同一对纯函数。
 */
export const TARGETS = ['staff', 'purchase'] as const;
export const DECLARED_GRANTS = [
  staffPurchaseRequestGrant,
  staffShortageGrant,
  purchaseRequestPageGrant,
  purchaseShortageConvertGrant,
] as const;

export interface UpgradeLogger {
  info(message: string): void;
}
export interface R017InitiatorScopeUpgradeServices {
  readonly authorization: Pick<AppAuthorization, 'permissionSets' | 'compositeResources'>;
}

/** 只核对 composite 授权的动作；页面授权没有动作声明可校验。 */
export function declarationProblem(
  authz: R017InitiatorScopeUpgradeServices['authorization'],
): string | undefined {
  for (const grant of DECLARED_GRANTS) {
    if (grant.resource.type !== 'composite') continue;
    for (const action of grant.actions) {
      if (!authz.compositeResources.getAction(grant.resource.id, action.action)) {
        return `unknown ${grant.resource.id} action ${action.action}`;
      }
      const problem = authz.compositeResources.validateGrant({
        resource: grant.resource,
        action: action.action,
        policy: action.policy,
      });
      if (problem !== undefined) return problem;
    }
  }
  return undefined;
}

export async function upgradeR017InitiatorScope(
  services: R017InitiatorScopeUpgradeServices,
  logger: UpgradeLogger,
): Promise<InitiatorScopeRevokeReport> {
  const { authorization: authz } = services;
  const problem = declarationProblem(authz);
  if (problem !== undefined) {
    logger.info(`[r017-initiator] declaration mismatch: ${problem}; nothing written`);
    return { changed: [], unchanged: [], missing: [], invalid: [...TARGETS] };
  }
  const changed: string[] = [];
  const unchanged: string[] = [];
  const missing: string[] = [];
  const sets = await authz.permissionSets.list();
  for (const target of TARGETS) {
    const set = sets.find((entry) => entry.key === target);
    if (set === undefined) {
      logger.info(`[r017-initiator] ${target}: role missing; nothing written`);
      missing.push(target);
      continue;
    }
    const stored = structuredClone(set.grants) as unknown as Parameters<
      typeof revokeInitiatorGrants
    >[0];
    const result: InitiatorScopeRevokeResult = target === 'staff'
      ? revokeInitiatorGrants(stored)
      : grantPurchaseShortageConvert(stored);
    if (!result.changed) {
      logger.info(`[r017-initiator] ${target}: already at scope; nothing written`);
      unchanged.push(target);
      continue;
    }
    if (set.revision === undefined) {
      logger.info(`[r017-initiator] ${target}: no revision; refusing to overwrite; nothing written`);
      throw new Error(`[r017-initiator] ${target}: permission set has no revision; reload and rerun`);
    }
    try {
      await authz.permissionSets.update(
        target,
        { key: target, grants: result.grants as unknown as CreatePermissionSetInput['grants'] },
        set.revision,
      );
    } catch (error) {
      logger.info(
        error instanceof PermissionSetConflictError
          ? `[r017-initiator] ${target}: revision changed since read; nothing written`
          : `[r017-initiator] ${target}: update failed; nothing written`,
      );
      throw error;
    }
    logger.info(`[r017-initiator] ${target}: ${result.removed.join(', ')}`);
    changed.push(target);
  }
  return { changed, unchanged, missing, invalid: [] };
}

export default class AuthzUpgradeR017InitiatorScope extends AppCommand {
  static summary = 'Narrow the staff initiator scope and give purchase the shortage convert action (existing installations).';

  static description =
    'Seed only runs on new installations. This command removes purchaseRequests.create/update/submit/void (keeping view for a person’s own old requests), materialShortages.convert and the purchaseRequests page access from staff, and adds materialShortages.convert to purchase only — purchasing materials is initiated by planning and purchasing, so this is a narrowing, not a broadening. Planning and every other role are untouched, as are staff leave approvals and the shortage create/view/update grants. It creates no role, writes no user assignment and rewrites no other grant. Idempotent: a second run writes nothing and leaves revisions alone. Grants whose declared shape does not match are skipped, and writes carry the revision that was read, so a concurrent edit is reported instead of overwritten. Reload and rerun after a conflict.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<InitiatorScopeRevokeReport> {
    await this.parse(AuthzUpgradeR017InitiatorScope);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: R017InitiatorScopeUpgradeServices = {
        authorization: app.container.resolve(authorizationToken) as unknown as R017InitiatorScopeUpgradeServices['authorization'],
      };
      return await upgradeR017InitiatorScope(services, { info: (message) => this.log(message) });
    });
  }
}
