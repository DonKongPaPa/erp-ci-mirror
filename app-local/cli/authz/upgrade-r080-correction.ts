import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import {
  correctionGrant,
  TARGET_ROLES,
} from '../../database/main/seeds/202611280042_seed_document_correction_grants.js';

/**
 * R-080 一期第二片的升级步骤：`pnpm nocobase authz upgrade-r080-correction`。
 *
 * 已有环境给现成业务角色补 `request` / `view`（仅本人），staff 另补 `review`。
 * 不建角色、不改用户指派、不覆盖已有授权；带 revision，声明对不上整条跳过，
 * 幂等：重跑不写、revision 不变。动作清单与 042 种子同一处常量。
 */
export interface UpgradeLogger {
  info(message: string): void;
}
export interface R080CorrectionUpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}
export interface R080CorrectionUpgradeServices {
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
  if (!(TARGET_ROLES as readonly string[]).includes(target)) return [];
  return [correctionGrant(target) as unknown as StoredGrant];
}

function problemWith(
  authz: R080CorrectionUpgradeServices['authorization'],
  candidate: StoredGrant,
): string | undefined {
  for (const action of candidate.actions) {
    const problem = authz.compositeResources.validateGrant({
      resource: candidate.resource,
      action: action.action,
      policy: action.policy,
    });
    if (problem !== undefined) return problem;
  }
  return undefined;
}

/** 资源、动作、范围三者都对上才算已经补过。 */
function hasEffectiveGrant(
  authz: R080CorrectionUpgradeServices['authorization'],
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
  authz: R080CorrectionUpgradeServices['authorization'],
  target: string,
  set: StoredSet,
  grants: CreatePermissionSetInput['grants'],
  logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info(`[r080-correction] ${target}: no revision; refusing to overwrite; nothing written`);
    throw new Error(`[r080-correction] ${target}: permission set has no revision; reload and rerun`);
  }
  try {
    await authz.permissionSets.update(target, { key: target, grants }, set.revision);
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? `[r080-correction] ${target}: revision changed since read; nothing written; reload and rerun`
        : `[r080-correction] ${target}: update failed; nothing written; reload and rerun`,
    );
    throw error;
  }
}

export async function upgradeR080Correction(
  services: R080CorrectionUpgradeServices,
  logger: UpgradeLogger,
): Promise<R080CorrectionUpgradeReport> {
  const { authorization: authz } = services;
  const changed: string[] = [];
  const unchanged: string[] = [];
  const missing: string[] = [];
  const invalid: string[] = [];
  const sets = await authz.permissionSets.list();
  const needed = TARGET_ROLES.flatMap((target) => neededGrants(target));
  const problem = needed
    .map((candidate) => problemWith(authz, candidate))
    .find((entry) => entry !== undefined);
  if (problem !== undefined) {
    for (const target of TARGET_ROLES) {
      logger.info(`[r080-correction] ${target}: declaration mismatch: ${problem}; nothing written`);
      invalid.push(target);
    }
    return { targets: [...TARGET_ROLES], changed, unchanged, missing, invalid };
  }

  for (const target of TARGET_ROLES) {
    const set = sets.find((entry) => entry.key === target);
    if (set === undefined) {
      logger.info(`[r080-correction] ${target}: role not found; run earlier upgrades first; skipped`);
      missing.push(target);
      continue;
    }
    const stored = structuredClone(set.grants) as unknown as StoredGrant[];
    const additions = neededGrants(target).filter(
      (candidate) => !hasEffectiveGrant(authz, stored, candidate),
    );
    if (additions.length === 0) {
      logger.info(`[r080-correction] ${target}: already has the grants; nothing written`);
      unchanged.push(target);
      continue;
    }
    const grants = [...stored, ...additions] as unknown as CreatePermissionSetInput['grants'];
    await updateWithRevision(authz, target, set as StoredSet, grants, logger);
    changed.push(target);
  }

  return { targets: [...TARGET_ROLES], changed, unchanged, missing, invalid };
}

export default class AuthzUpgradeR080Correction extends AppCommand {
  static summary = 'Grant document correction actions to business roles (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds documentCorrections request/view (creator-only) to the business roles and review to staff, and nothing else: no new role, no other action, no user assignment, no existing grant rewritten. Idempotent: a second run writes nothing and leaves the revision alone. Writes carry the revision that was read.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R080CorrectionUpgradeReport> {
    await this.parse(AuthzUpgradeR080Correction);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: R080CorrectionUpgradeServices = {
        authorization: app.container.resolve(authorizationToken) as unknown as R080CorrectionUpgradeServices['authorization'],
      };
      return await upgradeR080Correction(services, { info: (message) => this.log(message) });
    });
  }
}
