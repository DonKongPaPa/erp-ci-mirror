import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import {
  PRODUCTION_MATERIAL_ACTIONS_BY_ROLE,
  PRODUCTION_MATERIAL_ROLES,
} from '../../database/main/seeds/202611280037_seed_work_order_material_grants.js';

/**
 * R-020 复刻波 3 的升级步骤：`pnpm nocobase authz upgrade-r020-work-order-materials`。
 *
 * 已有环境给五个现成角色补领料、退料与窄读动作；不建角色、不补用户指派、不覆盖已有授权。
 * 幂等、带 revision、声明对不上整条跳过、只加不改，重跑不写。动作清单与 037 种子同一处常量。
 */
export const TARGETS = [...PRODUCTION_MATERIAL_ROLES] as const;

export const ACTIONS_BY_ROLE: Readonly<
  Record<string, Readonly<Record<string, readonly string[]>>>
> = PRODUCTION_MATERIAL_ACTIONS_BY_ROLE;

export interface UpgradeLogger {
  info(message: string): void;
}
export interface R020WorkOrderMaterialsUpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}
export interface R020WorkOrderMaterialsUpgradeServices {
  readonly authorization: Pick<AppAuthorization, 'permissionSets' | 'compositeResources'>;
}
interface StoredGrantAction {
  action: string;
  policy?: { type: string; scopes?: Record<string, unknown> };
}
interface StoredGrant {
  resource: { type: string; id: string };
  actions: StoredGrantAction[];
}
interface StoredSet {
  readonly revision?: string;
  readonly grants: CreatePermissionSetInput['grants'];
}

export function neededGrants(target: string): StoredGrant[] {
  const resources = ACTIONS_BY_ROLE[target];
  if (resources === undefined) return [];
  return Object.entries(resources).map(([id, actions]) => ({
    resource: { type: 'composite', id },
    actions: actions.map((action) => ({ action })),
  }));
}

function problemWith(
  authz: R020WorkOrderMaterialsUpgradeServices['authorization'],
  candidate: StoredGrant,
): string | undefined {
  for (const action of candidate.actions) {
    if (!authz.compositeResources.getAction(candidate.resource.id, action.action)) {
      return `unknown ${candidate.resource.id} action ${action.action}`;
    }
    const problem = authz.compositeResources.validateGrant({
      resource: candidate.resource,
      action: action.action,
      policy: action.policy,
    });
    if (problem !== undefined) return problem;
  }
  return undefined;
}

/** 带展不开的条件不算已经补过：与 037 种子的「本条授权在不在」同一口径。 */
function hasEffectiveGrant(
  authz: R020WorkOrderMaterialsUpgradeServices['authorization'],
  stored: readonly StoredGrant[],
  candidate: StoredGrant,
): boolean {
  return stored.some(
    (entry) =>
      entry.resource.type === candidate.resource.type &&
      entry.resource.id === candidate.resource.id &&
      candidate.actions.every((action) =>
        entry.actions.some(
          (have) =>
            have.action === action.action &&
            JSON.stringify(have.policy) === JSON.stringify(action.policy) &&
            authz.compositeResources.validateGrant({
              resource: candidate.resource, action: have.action, policy: have.policy,
            }) === undefined,
        ),
      ),
  );
}

async function updateWithRevision(
  authz: R020WorkOrderMaterialsUpgradeServices['authorization'],
  target: string,
  set: StoredSet,
  grants: CreatePermissionSetInput['grants'],
  logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info(`[r020-work-order-materials] ${target}: no revision; refusing to overwrite; nothing written`);
    throw new Error(`[r020-work-order-materials] ${target}: permission set has no revision; reload and rerun`);
  }
  try {
    await authz.permissionSets.update(target, { key: target, grants }, set.revision);
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? `[r020-work-order-materials] ${target}: revision changed since read; nothing written; reload and rerun`
        : `[r020-work-order-materials] ${target}: update failed; nothing written; reload and rerun`,
    );
    throw error;
  }
}

export async function upgradeR020WorkOrderMaterials(
  services: R020WorkOrderMaterialsUpgradeServices,
  logger: UpgradeLogger,
): Promise<R020WorkOrderMaterialsUpgradeReport> {
  const { authorization: authz } = services;
  const changed: string[] = [];
  const unchanged: string[] = [];
  const missing: string[] = [];
  const invalid: string[] = [];
  const sets = await authz.permissionSets.list();
  const needed = TARGETS.flatMap((target) => neededGrants(target));
  const problem = needed
    .map((candidate) => problemWith(authz, candidate))
    .find((entry) => entry !== undefined);
  if (problem !== undefined) {
    for (const target of TARGETS) {
      logger.info(`[r020-work-order-materials] ${target}: declaration mismatch: ${problem}; nothing written`);
      invalid.push(target);
    }
    return { targets: [...TARGETS], changed, unchanged, missing, invalid };
  }

  for (const target of TARGETS) {
    const set = sets.find((entry) => entry.key === target);
    if (set === undefined) {
      logger.info(`[r020-work-order-materials] ${target}: role not found; nothing written; skipped`);
      missing.push(target);
      continue;
    }
    const stored = structuredClone(set.grants) as unknown as StoredGrant[];
    const candidates = neededGrants(target);
    const additions = candidates.filter(
      (candidate) => !hasEffectiveGrant(authz, stored, candidate),
    );
    if (additions.length === 0) {
      logger.info(`[r020-work-order-materials] ${target}: already has the grants; nothing written`);
      unchanged.push(target);
      continue;
    }
    const grants = [...stored, ...additions] as unknown as CreatePermissionSetInput['grants'];
    await updateWithRevision(authz, target, set as StoredSet, grants, logger);
    changed.push(target);
  }

  return { targets: [...TARGETS], changed, unchanged, missing, invalid };
}

export default class AuthzUpgradeR020WorkOrderMaterials extends AppCommand {
  static summary = 'Grant production issue, material return and receipt-view actions to the designed roles.';

  static description =
    'Seed only runs on new installations. This command adds productionIssues, materialReturns and workOrders.receiptView actions to five existing roles, and nothing else: no new role, no user assignment, no existing grant rewritten. Idempotent: a second run writes nothing and leaves the revision alone.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R020WorkOrderMaterialsUpgradeReport> {
    await this.parse(AuthzUpgradeR020WorkOrderMaterials);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: R020WorkOrderMaterialsUpgradeServices = {
        authorization: app.container.resolve(authorizationToken) as unknown as R020WorkOrderMaterialsUpgradeServices['authorization'],
      };
      return await upgradeR020WorkOrderMaterials(services, { info: (message) => this.log(message) });
    });
  }
}
