import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import { staffShortageWritableGrant } from '../../database/main/seeds/202611300001_seed_initiator_scope_revocation.js';

/**
 * R-019 波 3 加片二：已有环境跑 `pnpm nocobase authz upgrade-r019-shortage`。
 *
 * 四个现成角色：planning 五个动作、staff 按建单人收窄但不含 convert、craft 与 purchase 只读。
 * 发起范围收窄后 staff 的声明不再含 convert，旧命令不能把转请购重新加回来。
 * 不建角色、不补用户指派、不改已有授权；幂等、带 revision、声明对不上整条跳过，重跑不写。
 */
export const TARGETS = ['planning', 'staff', 'craft', 'purchase'] as const;
export const WRITER_ACTIONS = ['view', 'create', 'update', 'convert', 'void'] as const;
export const RESOURCE = 'materialShortages';
export const CREATOR_OWN = 'materialShortage.creatorOwn';

export interface UpgradeLogger { info(message: string): void; }
export interface R019ShortageUpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly created: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}
export interface R019ShortageUpgradeServices {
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

const grant = (actions: readonly { action: string; policy?: unknown }[]): StoredGrant => ({
  resource: { type: 'composite', id: RESOURCE },
  actions: actions.map((entry) => ({
    action: entry.action,
    ...(entry.policy === undefined ? {} : { policy: entry.policy as StoredGrantAction['policy'] }),
  })),
});

/** 与种子 202611280033 一致，唯 staff 按 2026-11-30 的收窄不含 convert。 */
export function neededGrants(): Readonly<Record<string, StoredGrant>> {
  const reader = grant([{ action: 'view' }]);
  return {
    planning: grant(WRITER_ACTIONS.map((action) => ({ action }))),
    staff: grant(staffShortageWritableGrant.actions),
    craft: reader,
    purchase: reader,
  };
}

function validateGrant(
  authz: R019ShortageUpgradeServices['authorization'],
  candidate: StoredGrant,
): string | undefined {
  for (const action of candidate.actions) {
    if (!authz.compositeResources.getAction(RESOURCE, action.action)) {
      return `unknown ${RESOURCE} action ${action.action}`;
    }
    const problem = authz.compositeResources.validateGrant({
      resource: candidate.resource, action: action.action, policy: action.policy,
    });
    if (problem !== undefined) return problem;
  }
  return undefined;
}

function hasEffectiveGrant(
  authz: R019ShortageUpgradeServices['authorization'],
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
  authz: R019ShortageUpgradeServices['authorization'],
  target: string,
  set: StoredSet,
  grants: CreatePermissionSetInput['grants'],
  logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info(`[r019-shortage] ${target}: no revision; refusing to overwrite; nothing written`);
    throw new Error(`[r019-shortage] ${target}: permission set has no revision; reload and rerun`);
  }
  try {
    await authz.permissionSets.update(target, { key: target, grants }, set.revision);
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? `[r019-shortage] ${target}: revision changed since read; nothing written`
        : `[r019-shortage] ${target}: update failed; nothing written`,
    );
    throw error;
  }
}

export async function upgradeR019Shortage(
  services: R019ShortageUpgradeServices,
  logger: UpgradeLogger,
): Promise<R019ShortageUpgradeReport> {
  const { authorization: authz } = services;
  const changed: string[] = [];
  const unchanged: string[] = [];
  const missing: string[] = [];
  const invalid: string[] = [];
  const need = neededGrants();
  const problem = TARGETS.map((target) => validateGrant(authz, need[target]!))
    .find((entry) => entry !== undefined);
  if (problem !== undefined) {
    logger.info(`[r019-shortage] declaration mismatch: ${problem}; nothing written`);
    return { targets: [...TARGETS], changed, created: [], unchanged, missing, invalid: [...TARGETS] };
  }
  const sets = await authz.permissionSets.list();
  for (const target of TARGETS) {
    const set = sets.find((entry) => entry.key === target);
    if (set === undefined) {
      logger.info(`[r019-shortage] ${target}: role missing; nothing written`);
      missing.push(target);
      continue;
    }
    const stored = structuredClone(set.grants) as unknown as StoredGrant[];
    const candidate = need[target]!;
    if (hasEffectiveGrant(authz, stored, candidate)) {
      logger.info(`[r019-shortage] ${target}: already has all grants; nothing written`);
      unchanged.push(target);
      continue;
    }
    await updateWithRevision(
      authz, target, set as StoredSet,
      [...stored, candidate] as unknown as CreatePermissionSetInput['grants'], logger,
    );
    changed.push(target);
  }
  return { targets: [...TARGETS], changed, created: [], unchanged, missing, invalid };
}

export default class AuthzUpgradeR019Shortage extends AppCommand {
  static summary = 'Grant material-shortage actions to planning, staff, craft and purchase (existing installations).';

  static description =
    'Seed only runs on new installations. This command grants materialShortages.view/create/update/convert/void to planning, materialShortages.view/create/update/void scoped to the creator to staff (convert was removed by the initiator-scope narrowing), and materialShortages.view to craft and purchase. It creates no role, writes no user assignment, rewrites no existing grant, carries the revision it read, and writes nothing on a second run or a declaration mismatch.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R019ShortageUpgradeReport> {
    await this.parse(AuthzUpgradeR019Shortage);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: R019ShortageUpgradeServices = {
        authorization: app.container.resolve(authorizationToken) as unknown as R019ShortageUpgradeServices['authorization'],
      };
      return await upgradeR019Shortage(services, { info: (message) => this.log(message) });
    });
  }
}
