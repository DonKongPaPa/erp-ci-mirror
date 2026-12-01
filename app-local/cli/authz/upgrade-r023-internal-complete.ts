import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import {
  INTERNAL_COMPLETE_ACTIONS_BY_ROLE,
  INTERNAL_COMPLETE_ROLES,
} from '../../database/main/seeds/202612010022_seed_internal_production_complete_grant.js';

/**
 * R-023 复刻补齐第三批（RS-MFG-015）的升级步骤：
 * `pnpm nocobase authz upgrade-r023-internal-complete`。
 *
 * 已有环境给能下达内部生产单的两个角色补 complete 动作；不建角色、不补用户指派、
 * 不覆盖已有授权、别的角色一行不动。幂等、带 revision、声明对不上整条跳过、
 * 只加不改，重跑不写。动作清单与 202612010022 种子同一处常量。
 */
export const TARGETS = INTERNAL_COMPLETE_ROLES;

export const ACTIONS_BY_ROLE: Readonly<
  Record<string, Readonly<Record<string, readonly string[]>>>
> = Object.fromEntries(
  INTERNAL_COMPLETE_ROLES.map((role) => [
    role,
    Object.fromEntries(
      (INTERNAL_COMPLETE_ACTIONS_BY_ROLE[role] ?? []).map((id) => [id, ['complete']]),
    ),
  ]),
);

export interface UpgradeLogger {
  info(message: string): void;
}
export interface R023InternalCompleteUpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}
export interface R023InternalCompleteUpgradeServices {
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
  authz: R023InternalCompleteUpgradeServices['authorization'],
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

/** 带展不开的条件不算已经补过：与种子的「本条授权在不在」同一口径。 */
function hasEffectiveGrant(
  authz: R023InternalCompleteUpgradeServices['authorization'],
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
  authz: R023InternalCompleteUpgradeServices['authorization'],
  target: string,
  set: StoredSet,
  grants: CreatePermissionSetInput['grants'],
  logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info(`[r023-internal-complete] ${target}: no revision; refusing to overwrite; nothing written`);
    throw new Error(`[r023-internal-complete] ${target}: permission set has no revision; reload and rerun`);
  }
  try {
    await authz.permissionSets.update(target, { key: target, grants }, set.revision);
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? `[r023-internal-complete] ${target}: revision changed since read; nothing written; reload and rerun`
        : `[r023-internal-complete] ${target}: update failed; nothing written; reload and rerun`,
    );
    throw error;
  }
}

export async function upgradeR023InternalComplete(
  services: R023InternalCompleteUpgradeServices,
  logger: UpgradeLogger,
): Promise<R023InternalCompleteUpgradeReport> {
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
      logger.info(`[r023-internal-complete] ${target}: declaration mismatch: ${problem}; nothing written`);
      invalid.push(target);
    }
    return { targets: [...TARGETS], changed, unchanged, missing, invalid };
  }

  for (const target of TARGETS) {
    const set = sets.find((entry) => entry.key === target);
    if (set === undefined) {
      logger.info(`[r023-internal-complete] ${target}: role not found; run upgrade-r023-mes first; skipped`);
      missing.push(target);
      continue;
    }
    const stored = structuredClone(set.grants) as unknown as StoredGrant[];
    const candidates = neededGrants(target);
    const additions = candidates.filter(
      (candidate) => !hasEffectiveGrant(authz, stored, candidate),
    );
    if (additions.length === 0) {
      logger.info(`[r023-internal-complete] ${target}: already has the grants; nothing written`);
      unchanged.push(target);
      continue;
    }
    const grants = [...stored, ...additions] as unknown as CreatePermissionSetInput['grants'];
    await updateWithRevision(authz, target, set as StoredSet, grants, logger);
    changed.push(target);
  }

  return { targets: [...TARGETS], changed, unchanged, missing, invalid };
}

export default class AuthzUpgradeR023InternalComplete extends AppCommand {
  static summary = 'Grant the internal-production complete action to the two issuing roles (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds the internalProductionOrders.complete action to planning and production, and nothing else: no new role, no other action, no user assignment, no existing grant rewritten, and no other role touched. Idempotent: a second run writes nothing and leaves the revision alone. Writes carry the revision that was read. Reload and rerun after a conflict or a declaration mismatch.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R023InternalCompleteUpgradeReport> {
    await this.parse(AuthzUpgradeR023InternalComplete);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: R023InternalCompleteUpgradeServices = {
        authorization: app.container.resolve(authorizationToken) as unknown as R023InternalCompleteUpgradeServices['authorization'],
      };
      return await upgradeR023InternalComplete(services, { info: (message) => this.log(message) });
    });
  }
}
