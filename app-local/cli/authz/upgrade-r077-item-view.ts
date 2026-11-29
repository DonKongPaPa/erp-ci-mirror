import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import {
  ITEM_VIEW_ACTION,
  ITEM_VIEW_ROLES,
  itemViewGrantsFor,
} from '../../database/main/seeds/202611280043_seed_item_view_for_warehouse_production_grants.js';

/**
 * 已有环境补 items.view：`pnpm nocobase authz upgrade-r077-item-view`。
 *
 * 种子只对新建环境生效；存量环境的仓管与车间拿不到这个动作，表单取不到物料。
 * 这条命令只给这两个现成角色补 items.view：不建角色、不补用户指派、不覆盖已有授权，
 * 也不给价格动作与写动作。每条授权单独判「已有」，能按当前声明展开才算已有。
 * 写入带读到的 revision：读到之后有人改过角色就报错退出、重载重跑，不覆盖别人的改动。
 * 声明对不上时整条跳过、不写库。幂等：第二遍什么都不写，revision 也不变。
 * 动作清单与 043 种子同一处常量。
 */
export const TARGETS: readonly string[] = [...ITEM_VIEW_ROLES];

export interface UpgradeLogger {
  info(message: string): void;
}
export interface R077ItemViewUpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}
export interface R077ItemViewUpgradeServices {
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
  if (!TARGETS.includes(target)) return [];
  return itemViewGrantsFor(target) as unknown as StoredGrant[];
}

function problemWith(
  authz: R077ItemViewUpgradeServices['authorization'],
  candidate: StoredGrant,
): string | undefined {
  if (!authz.compositeResources.getAction(candidate.resource.id, ITEM_VIEW_ACTION)) {
    return `unknown ${candidate.resource.id} action ${ITEM_VIEW_ACTION}`;
  }
  return authz.compositeResources.validateGrant({
    resource: candidate.resource,
    action: ITEM_VIEW_ACTION,
    policy: undefined,
  });
}

/** 带展不开的条件不算已经补过：与 043 种子的「本条授权在不在」同一口径。 */
function hasEffectiveGrant(
  authz: R077ItemViewUpgradeServices['authorization'],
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
  authz: R077ItemViewUpgradeServices['authorization'],
  target: string,
  set: StoredSet,
  grants: CreatePermissionSetInput['grants'],
  logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info(`[r077-item-view] ${target}: no revision; refusing to overwrite; nothing written`);
    throw new Error(`[r077-item-view] ${target}: permission set has no revision; reload and rerun`);
  }
  try {
    await authz.permissionSets.update(target, { key: target, grants }, set.revision);
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? `[r077-item-view] ${target}: revision changed since read; nothing written; reload and rerun`
        : `[r077-item-view] ${target}: update failed; nothing written; reload and rerun`,
    );
    throw error;
  }
}

export async function upgradeR077ItemView(
  services: R077ItemViewUpgradeServices,
  logger: UpgradeLogger,
): Promise<R077ItemViewUpgradeReport> {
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
      logger.info(`[r077-item-view] ${target}: declaration mismatch: ${problem}; nothing written`);
      invalid.push(target);
    }
    return { targets: [...TARGETS], changed, unchanged, missing, invalid };
  }

  for (const target of TARGETS) {
    const set = sets.find((entry) => entry.key === target);
    if (set === undefined) {
      logger.info(`[r077-item-view] ${target}: role not found; run earlier upgrades first; skipped`);
      missing.push(target);
      continue;
    }
    const stored = structuredClone(set.grants) as unknown as StoredGrant[];
    const candidates = neededGrants(target);
    const additions = candidates.filter(
      (candidate) => !hasEffectiveGrant(authz, stored, candidate),
    );
    if (additions.length === 0) {
      logger.info(`[r077-item-view] ${target}: already has items.view; nothing written`);
      unchanged.push(target);
      continue;
    }
    const grants = [...stored, ...additions] as unknown as CreatePermissionSetInput['grants'];
    await updateWithRevision(authz, target, set as StoredSet, grants, logger);
    changed.push(target);
  }

  return { targets: [...TARGETS], changed, unchanged, missing, invalid };
}

export default class AuthzUpgradeR077ItemView extends AppCommand {
  static summary = 'Grant items.view to warehouse and production (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds exactly one read action, items.view, to the two existing roles warehouse and production, so their stock and issue forms can list materials. It gives neither price action (viewPurchasePrice / viewSalesPrice) nor the write action (manage), creates no role, adds no user assignment and rewrites no existing grant. Idempotent: a second run writes nothing and leaves the revision alone. Writes carry the revision that was read; a concurrent edit is reported instead of overwritten.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R077ItemViewUpgradeReport> {
    await this.parse(AuthzUpgradeR077ItemView);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: R077ItemViewUpgradeServices = {
        authorization: app.container.resolve(authorizationToken) as unknown as R077ItemViewUpgradeServices['authorization'],
      };
      return await upgradeR077ItemView(services, { info: (message) => this.log(message) });
    });
  }
}
