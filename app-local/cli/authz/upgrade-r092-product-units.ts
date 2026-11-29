import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import { PRODUCT_UNITS } from '../../database/main/seeds/202611280036_seed_product_unit_grants.js';

/**
 * R-092 的升级步骤：`pnpm nocobase authz upgrade-r092-product-units`。
 *
 * 已有环境给三个现成角色补单台码动作；不建角色、不补用户指派、不覆盖已有授权。
 * 幂等、带 revision、声明对不上整条跳过、只加不改，重跑不写。
 * 动作清单与 036 种子同一处常量。
 */
export const TARGETS = ['planning', 'warehouse', 'production'] as const;

export const ACTIONS_BY_ROLE: Readonly<
  Record<string, Readonly<Record<string, readonly string[]>>>
> = {
  planning: { [PRODUCT_UNITS]: ['generate', 'view', 'void'] },
  warehouse: { [PRODUCT_UNITS]: ['generate', 'lookup', 'view', 'void'] },
  production: { [PRODUCT_UNITS]: ['lookup'] },
};

export interface UpgradeLogger {
  info(message: string): void;
}
export interface R092ProductUnitsUpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}
export interface R092ProductUnitsUpgradeServices {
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
  authz: R092ProductUnitsUpgradeServices['authorization'],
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

/** 带展不开的条件不算已经补过：与 036 种子的「本条授权在不在」同一口径。 */
function hasEffectiveGrant(
  authz: R092ProductUnitsUpgradeServices['authorization'],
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
  authz: R092ProductUnitsUpgradeServices['authorization'],
  target: string,
  set: StoredSet,
  grants: CreatePermissionSetInput['grants'],
  logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info(`[r092-product-units] ${target}: no revision; refusing to overwrite; nothing written`);
    throw new Error(`[r092-product-units] ${target}: permission set has no revision; reload and rerun`);
  }
  try {
    await authz.permissionSets.update(target, { key: target, grants }, set.revision);
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? `[r092-product-units] ${target}: revision changed since read; nothing written; reload and rerun`
        : `[r092-product-units] ${target}: update failed; nothing written; reload and rerun`,
    );
    throw error;
  }
}

export async function upgradeR092ProductUnits(
  services: R092ProductUnitsUpgradeServices,
  logger: UpgradeLogger,
): Promise<R092ProductUnitsUpgradeReport> {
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
      logger.info(`[r092-product-units] ${target}: declaration mismatch: ${problem}; nothing written`);
      invalid.push(target);
    }
    return { targets: [...TARGETS], changed, unchanged, missing, invalid };
  }

  for (const target of TARGETS) {
    const set = sets.find((entry) => entry.key === target);
    if (set === undefined) {
      logger.info(`[r092-product-units] ${target}: role not found; run earlier upgrades first; skipped`);
      missing.push(target);
      continue;
    }
    const stored = structuredClone(set.grants) as unknown as StoredGrant[];
    const candidates = neededGrants(target);
    const additions = candidates.filter(
      (candidate) => !hasEffectiveGrant(authz, stored, candidate),
    );
    if (additions.length === 0) {
      logger.info(`[r092-product-units] ${target}: already has the grants; nothing written`);
      unchanged.push(target);
      continue;
    }
    const grants = [...stored, ...additions] as unknown as CreatePermissionSetInput['grants'];
    await updateWithRevision(authz, target, set as StoredSet, grants, logger);
    changed.push(target);
  }

  return { targets: [...TARGETS], changed, unchanged, missing, invalid };
}

export default class AuthzUpgradeR092ProductUnits extends AppCommand {
  static summary = 'Grant product-unit actions to planning, warehouse and production (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds productUnits actions to the three designed roles, and nothing else: no new role, no other action, no user assignment, no existing grant rewritten. Idempotent: a second run writes nothing and leaves the revision alone. Writes carry the revision that was read.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R092ProductUnitsUpgradeReport> {
    await this.parse(AuthzUpgradeR092ProductUnits);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: R092ProductUnitsUpgradeServices = {
        authorization: app.container.resolve(authorizationToken) as unknown as R092ProductUnitsUpgradeServices['authorization'],
      };
      return await upgradeR092ProductUnits(services, { info: (message) => this.log(message) });
    });
  }
}
