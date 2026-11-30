import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import {
  DEPT_MANAGER_GRANTS,
  DEPT_MANAGER_TARGET,
  grantDeptManagerRequests,
  type DeptManagerRequestGrantReport,
  type DeptManagerRequestGrantResult,
} from '../../database/main/seeds/202611300005_seed_dept_manager_request_grants.ts';

/**
 * 已有环境没跑种子时：`pnpm nocobase authz upgrade-r017-dept-manager-requests`。
 *
 * 只给 dept_manager 补 purchaseRequests 四个写动作（仅本人）与请购单页面 access；
 * 不给缺料 convert、不给 salesOrders、不建角色、不补用户指派、不动别的角色。
 * 幂等、带 revision，声明对不上整条跳过、冲突不写；与种子共用同一纯函数。
 */
export interface UpgradeLogger {
  info(message: string): void;
}
export interface R017DeptManagerRequestsServices {
  readonly authorization: Pick<AppAuthorization, 'permissionSets' | 'compositeResources'>;
}

/** 只核对 composite 授权的动作；页面授权没有动作声明可校验。 */
export function declarationProblem(
  authz: R017DeptManagerRequestsServices['authorization'],
): string | undefined {
  for (const grant of DEPT_MANAGER_GRANTS) {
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

export async function upgradeR017DeptManagerRequests(
  services: R017DeptManagerRequestsServices,
  logger: UpgradeLogger,
): Promise<DeptManagerRequestGrantReport> {
  const { authorization: authz } = services;
  const problem = declarationProblem(authz);
  if (problem !== undefined) {
    logger.info(`[r017-dept-manager] declaration mismatch: ${problem}; nothing written`);
    return { changed: [], unchanged: [], missing: [DEPT_MANAGER_TARGET] };
  }
  const sets = await authz.permissionSets.list();
  const set = sets.find((entry) => entry.key === DEPT_MANAGER_TARGET);
  if (set === undefined) {
    logger.info(`[r017-dept-manager] ${DEPT_MANAGER_TARGET}: role missing; nothing written`);
    return { changed: [], unchanged: [], missing: [DEPT_MANAGER_TARGET] };
  }
  const stored = structuredClone(set.grants) as unknown as Parameters<
    typeof grantDeptManagerRequests
  >[0];
  const result: DeptManagerRequestGrantResult = grantDeptManagerRequests(stored);
  if (!result.changed) {
    logger.info(`[r017-dept-manager] ${DEPT_MANAGER_TARGET}: already granted; nothing written`);
    return { changed: [], unchanged: [DEPT_MANAGER_TARGET], missing: [] };
  }
  if (set.revision === undefined) {
    logger.info(
      `[r017-dept-manager] ${DEPT_MANAGER_TARGET}: no revision; refusing to overwrite; nothing written`,
    );
    throw new Error(
      `[r017-dept-manager] ${DEPT_MANAGER_TARGET}: permission set has no revision; reload and rerun`,
    );
  }
  try {
    await authz.permissionSets.update(
      DEPT_MANAGER_TARGET,
      {
        key: DEPT_MANAGER_TARGET,
        grants: result.grants as unknown as CreatePermissionSetInput['grants'],
      },
      set.revision,
    );
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? `[r017-dept-manager] ${DEPT_MANAGER_TARGET}: revision changed since read; nothing written`
        : `[r017-dept-manager] ${DEPT_MANAGER_TARGET}: update failed; nothing written`,
    );
    throw error;
  }
  logger.info(`[r017-dept-manager] ${DEPT_MANAGER_TARGET}: ${result.added.join(', ')}`);
  return { changed: [DEPT_MANAGER_TARGET], unchanged: [], missing: [] };
}

export default class AuthzUpgradeR017DeptManagerRequests extends AppCommand {
  static summary =
    'Give dept_manager the purchase-request write actions (own records) and the purchase-requests page (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds exactly two grants to dept_manager: purchaseRequests create/update/submit/void scoped to records the person created, and the purchaseRequests page access. It does not add materialShortages.convert, salesOrders or any other resource; it creates no role and writes no user assignment. Idempotent: a second run writes nothing and leaves the revision alone. Grants whose declared shape does not match are skipped, and the write carries the revision that was read so a concurrent edit is reported instead of overwritten. Reload and rerun after a conflict.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<DeptManagerRequestGrantReport> {
    await this.parse(AuthzUpgradeR017DeptManagerRequests);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: R017DeptManagerRequestsServices = {
        authorization: app.container.resolve(
          authorizationToken,
        ) as unknown as R017DeptManagerRequestsServices['authorization'],
      };
      return await upgradeR017DeptManagerRequests(services, {
        info: (message) => this.log(message),
      });
    });
  }
}
