import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import {
  grantRoutingRulesView,
  QUALITY_INSPECTOR_TARGET,
  routingRulesViewGrant,
  type RoutingRulesViewGrantReport,
  type RoutingRulesViewGrantResult,
} from '../../database/main/seeds/202611300008_seed_quality_inspector_routing_rules_view.ts';

/**
 * 已有环境没跑 007 种子时：
 * `pnpm nocobase authz upgrade-r003-quality-inspector-routing-rules`。
 * 只给质量员补 fqc.view 在派单规则表上的窄读；不扩其他四张表、不给写动作、
 * 不建角色、不补用户指派。与种子共用同一纯函数；幂等、带 revision。
 */
export interface UpgradeLogger {
  info(message: string): void;
}
export interface QualityInspectorRoutingRulesServices {
  readonly authorization: Pick<AppAuthorization, 'permissionSets' | 'compositeResources'>;
}

export function declarationProblem(
  authz: QualityInspectorRoutingRulesServices['authorization'],
): string | undefined {
  for (const action of routingRulesViewGrant.actions) {
    if (!authz.compositeResources.getAction('fqc', action.action)) {
      return `unknown fqc action ${action.action}`;
    }
    const problem = authz.compositeResources.validateGrant({
      resource: routingRulesViewGrant.resource,
      action: action.action,
      policy: action.policy,
    });
    if (problem !== undefined) return problem;
  }
  return undefined;
}

export async function upgradeQualityInspectorRoutingRules(
  services: QualityInspectorRoutingRulesServices,
  logger: UpgradeLogger,
): Promise<RoutingRulesViewGrantReport> {
  const { authorization: authz } = services;
  const problem = declarationProblem(authz);
  if (problem !== undefined) {
    logger.info(`[r003-inspector-rules] declaration mismatch: ${problem}; nothing written`);
    return { changed: [], unchanged: [], missing: [QUALITY_INSPECTOR_TARGET] };
  }
  const sets = await authz.permissionSets.list();
  const set = sets.find((entry) => entry.key === QUALITY_INSPECTOR_TARGET);
  if (set === undefined) {
    logger.info(`[r003-inspector-rules] ${QUALITY_INSPECTOR_TARGET}: role missing; nothing written`);
    return { changed: [], unchanged: [], missing: [QUALITY_INSPECTOR_TARGET] };
  }
  const stored = structuredClone(set.grants) as unknown as Parameters<
    typeof grantRoutingRulesView
  >[0];
  const result: RoutingRulesViewGrantResult = grantRoutingRulesView(stored);
  if (!result.changed) {
    logger.info(`[r003-inspector-rules] ${QUALITY_INSPECTOR_TARGET}: already granted; nothing written`);
    return { changed: [], unchanged: [QUALITY_INSPECTOR_TARGET], missing: [] };
  }
  if (set.revision === undefined) {
    logger.info(
      `[r003-inspector-rules] ${QUALITY_INSPECTOR_TARGET}: no revision; refusing to overwrite; nothing written`,
    );
    throw new Error(
      `[r003-inspector-rules] ${QUALITY_INSPECTOR_TARGET}: permission set has no revision; reload and rerun`,
    );
  }
  try {
    await authz.permissionSets.update(
      QUALITY_INSPECTOR_TARGET,
      {
        key: QUALITY_INSPECTOR_TARGET,
        grants: result.grants as unknown as CreatePermissionSetInput['grants'],
      },
      set.revision,
    );
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? `[r003-inspector-rules] ${QUALITY_INSPECTOR_TARGET}: revision changed since read; nothing written`
        : `[r003-inspector-rules] ${QUALITY_INSPECTOR_TARGET}: update failed; nothing written`,
    );
    throw error;
  }
  logger.info(`[r003-inspector-rules] ${QUALITY_INSPECTOR_TARGET}: ${result.added.join(', ')}`);
  return { changed: [QUALITY_INSPECTOR_TARGET], unchanged: [], missing: [] };
}

export default class AuthzUpgradeR003QualityInspectorRoutingRules extends AppCommand {
  static summary =
    'Give quality_inspector the narrow fqc.view read of routing rules (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds exactly one grant: fqc.view on the fqcRoutingRules table only, so the routing-rules card loads for the inspector. It does not widen messages, screenings, tickets or reviews, gives no write action, creates no role and assigns no user. Idempotent and revision-guarded; a declaration mismatch writes nothing. Reload and rerun after a conflict.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<RoutingRulesViewGrantReport> {
    await this.parse(AuthzUpgradeR003QualityInspectorRoutingRules);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: QualityInspectorRoutingRulesServices = {
        authorization: app.container.resolve(authorizationToken) as unknown as QualityInspectorRoutingRulesServices['authorization'],
      };
      return await upgradeQualityInspectorRoutingRules(services, {
        info: (message) => this.log(message),
      });
    });
  }
}
