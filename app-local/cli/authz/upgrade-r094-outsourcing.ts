import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import {
  OUTSOURCE_ACTIONS_BY_ROLE,
  OUTSOURCE_ROLES,
  RESOURCE,
} from '../../database/main/seeds/202611280035_seed_outsourcing_grants.js';

/**
 * R-094 第一片：`pnpm nocobase authz upgrade-r094-outsourcing`。
 *
 * 给已有环境的五个现成角色补委外动作：planning 建单/改/完成、purchase 只读、
 * finance 只读加工费、warehouse 作废、quality_inspector 只读。不建角色、不动别的角色、
 * 不补用户指派、不改任何已执行的种子。幂等、带 revision、声明对不上整条跳过；
 * 只看本条授权在不在，重跑不写、revision 不动。
 */
export const TARGETS = [...OUTSOURCE_ROLES] as const;

export interface UpgradeLogger { info(message: string): void; }
export interface R094OutsourceUpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}
export interface R094OutsourceUpgradeServices {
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
  readonly title?: CreatePermissionSetInput['title'];
  readonly grants: CreatePermissionSetInput['grants'];
}

const grant = (actions: readonly string[]): StoredGrant => ({
  resource: { type: 'composite', id: RESOURCE },
  actions: actions.map((action) => ({ action })),
});

/** 与种子 outsourcingGrant 逐条一致。 */
export function neededGrants(target: string): StoredGrant[] {
  const actions = OUTSOURCE_ACTIONS_BY_ROLE[target];
  if (actions === undefined) return [];
  return [grant(actions)];
}

function validateGrant(
  authz: R094OutsourceUpgradeServices['authorization'],
  candidate: StoredGrant,
): string | undefined {
  for (const action of candidate.actions) {
    if (!authz.compositeResources.getAction(candidate.resource.id, action.action)) {
      return `unknown ${candidate.resource.id} action ${action.action}`;
    }
    const problem = authz.compositeResources.validateGrant({
      resource: candidate.resource, action: action.action, policy: action.policy,
    });
    if (problem !== undefined) return problem;
  }
  return undefined;
}

function hasEffectiveGrant(
  authz: R094OutsourceUpgradeServices['authorization'],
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
            authz.compositeResources.validateGrant({
              resource: candidate.resource, action: have.action, policy: have.policy,
            }) === undefined,
        ),
      ),
  );
}

async function updateWithRevision(
  authz: R094OutsourceUpgradeServices['authorization'],
  target: string,
  set: StoredSet,
  grants: CreatePermissionSetInput['grants'],
  logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info(`[r094-outsourcing] ${target}: no revision; refusing to overwrite; nothing written`);
    throw new Error(`[r094-outsourcing] ${target}: permission set has no revision; reload and rerun`);
  }
  try {
    await authz.permissionSets.update(
      target,
      { key: target, ...(set.title === undefined ? {} : { title: set.title }), grants },
      set.revision,
    );
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? `[r094-outsourcing] ${target}: revision changed since read; nothing written; reload and rerun`
        : `[r094-outsourcing] ${target}: update failed; nothing written; reload and rerun`,
    );
    throw error;
  }
}

export async function upgradeR094Outsourcing(
  services: R094OutsourceUpgradeServices,
  logger: UpgradeLogger,
): Promise<R094OutsourceUpgradeReport> {
  const { authorization: authz } = services;
  const changed: string[] = [];
  const unchanged: string[] = [];
  const missing: string[] = [];
  const invalid: string[] = [];
  const sets = await authz.permissionSets.list();
  for (const target of TARGETS) {
    const set = sets.find((entry) => entry.key === target);
    if (set === undefined) {
      missing.push(target);
      continue;
    }
    const needed = neededGrants(target);
    const problem = needed
      .map((candidate) => validateGrant(authz, candidate))
      .find((entry) => entry !== undefined);
    if (problem !== undefined) {
      logger.info(`[r094-outsourcing] ${target}: declaration mismatch: ${problem}; nothing written`);
      invalid.push(target);
      continue;
    }
    const stored = structuredClone(set.grants) as unknown as StoredGrant[];
    const absent = needed.filter((candidate) => !hasEffectiveGrant(authz, stored, candidate));
    if (absent.length === 0) {
      logger.info(`[r094-outsourcing] ${target}: already has all grants; nothing written`);
      unchanged.push(target);
      continue;
    }
    await updateWithRevision(
      authz, target, set as StoredSet,
      [...stored, ...absent] as unknown as CreatePermissionSetInput['grants'], logger,
    );
    changed.push(target);
  }
  return { targets: [...TARGETS], changed, unchanged, missing, invalid };
}

export default class AuthzUpgradeR094Outsourcing extends AppCommand {
  static summary = 'Grant the five existing roles the outsourcing actions (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds outsourcingOrders.view to planning, purchase, finance, warehouse and quality_inspector; create/update/complete to planning; void to warehouse; feeView to finance. Nothing else: no new role, no other role, no user assignment, no existing grant rewritten. Idempotent: a second run writes nothing and leaves the revision alone. Writes carry the revision that was read. Reload and rerun after a conflict or a declaration mismatch.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R094OutsourceUpgradeReport> {
    await this.parse(AuthzUpgradeR094Outsourcing);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: R094OutsourceUpgradeServices = {
        authorization: app.container.resolve(authorizationToken) as unknown as R094OutsourceUpgradeServices['authorization'],
      };
      return await upgradeR094Outsourcing(services, { info: (message) => this.log(message) });
    });
  }
}
