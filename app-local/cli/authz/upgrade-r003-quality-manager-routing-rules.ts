import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import {
  grantManagerRoutingRulesView,
  QUALITY_MANAGER_TARGET,
  managerRoutingRulesViewGrant,
  type ManagerRoutingRulesViewGrantReport,
  type ManagerRoutingRulesViewGrantResult,
} from '../../database/main/seeds/202611300011_seed_quality_manager_routing_rules_view.ts';

/**
 * 已有环境没跑 011 种子时：
 * `pnpm nocobase authz upgrade-r003-quality-manager-routing-rules`。
 * 只给质量主管补 fqc.view 在派单规则表上的窄读；不扩其他四张表、不给写动作、
 * 不建角色、不补用户指派。与种子共用同一纯函数；幂等、带 revision。
 */
export interface UpgradeLogger {
  info(message: string): void;
}
export interface QualityManagerRoutingRulesServices {
  readonly authorization: Pick<AppAuthorization, 'permissionSets' | 'compositeResources'>;
}

export function declarationProblem(
  authz: QualityManagerRoutingRulesServices['authorization'],
): string | undefined {
  for (const action of managerRoutingRulesViewGrant.actions) {
    if (!authz.compositeResources.getAction('fqc', action.action)) {
      return `unknown fqc action ${action.action}`;
    }
    const problem = authz.compositeResources.validateGrant({
      resource: managerRoutingRulesViewGrant.resource,
      action: action.action,
      policy: action.policy,
    });
    if (problem !== undefined) return problem;
  }
  return undefined;
}

export async function upgradeQualityManagerRoutingRules(
  services: QualityManagerRoutingRulesServices,
  logger: UpgradeLogger,
): Promise<ManagerRoutingRulesViewGrantReport> {
  const { authorization: authz } = services;
  const problem = declarationProblem(authz);
  if (problem !== undefined) {
    logger.info(`[r003-manager-rules] declaration mismatch: ${problem}; nothing written`);
    return { changed: [], unchanged: [], missing: [QUALITY_MANAGER_TARGET] };
  }
  const sets = await authz.permissionSets.list();
  const set = sets.find((entry) => entry.key === QUALITY_MANAGER_TARGET);
  if (set === undefined) {
    logger.info(`[r003-manager-rules] ${QUALITY_MANAGER_TARGET}: role missing; nothing written`);
    return { changed: [], unchanged: [], missing: [QUALITY_MANAGER_TARGET] };
  }
  const stored = structuredClone(set.grants) as unknown as Parameters<
    typeof grantManagerRoutingRulesView
  >[0];
  const result: ManagerRoutingRulesViewGrantResult = grantManagerRoutingRulesView(stored);
  if (!result.changed) {
    logger.info(`[r003-manager-rules] ${QUALITY_MANAGER_TARGET}: already granted; nothing written`);
    return { changed: [], unchanged: [QUALITY_MANAGER_TARGET], missing: [] };
  }
  if (set.revision === undefined) {
    logger.info(
      `[r003-manager-rules] ${QUALITY_MANAGER_TARGET}: no revision; refusing to overwrite; nothing written`,
    );
    throw new Error(
      `[r003-manager-rules] ${QUALITY_MANAGER_TARGET}: permission set has no revision; reload and rerun`,
    );
  }
  try {
    await authz.permissionSets.update(
      QUALITY_MANAGER_TARGET,
      {
        key: QUALITY_MANAGER_TARGET,
        grants: result.grants as unknown as CreatePermissionSetInput['grants'],
      },
      set.revision,
    );
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? `[r003-manager-rules] ${QUALITY_MANAGER_TARGET}: revision changed since read; nothing written`
        : `[r003-manager-rules] ${QUALITY_MANAGER_TARGET}: update failed; nothing written`,
    );
    throw error;
  }
  logger.info(`[r003-manager-rules] ${QUALITY_MANAGER_TARGET}: ${result.added.join(', ')}`);
  return { changed: [QUALITY_MANAGER_TARGET], unchanged: [], missing: [] };
}

export default class AuthzUpgradeR003QualityManagerRoutingRules extends AppCommand {
  static summary =
    'Give quality_manager the narrow fqc.view read of routing rules (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds exactly one grant: fqc.view on the fqcRoutingRules table only, so the routing-rules card loads for the manager even when the stored view grant lost that scope. It does not widen messages, screenings, tickets or reviews, gives no write action, creates no role and assigns no user. Idempotent and revision-guarded; a declaration mismatch writes nothing. Reload and rerun after a conflict.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<ManagerRoutingRulesViewGrantReport> {
    await this.parse(AuthzUpgradeR003QualityManagerRoutingRules);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: QualityManagerRoutingRulesServices = {
        authorization: app.container.resolve(authorizationToken) as unknown as QualityManagerRoutingRulesServices['authorization'],
      };
      return await upgradeQualityManagerRoutingRules(services, {
        info: (message) => this.log(message),
      });
    });
  }
}
