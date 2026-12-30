import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import { craftItemsCreateGrants } from '../../database/main/seeds/202612220001_seed_craft_items_create_grant.js';

/**
 * 2026-12-22 待确认页 R133-02 的升级步骤：
 * `pnpm nocobase authz upgrade-r019-craft-items-create`。
 *
 * seed 只对新建环境生效。已有环境的 craft 缺 `items.create`（只能新建物料，
 * 数据库权限不含两个基准价；新建带价格会被端点拒绝）。本命令只给 craft 补
 * 这一项：不建角色、不写用户指派、不改已有授权、不给 `items.manage` /
 * `viewPurchasePrice` / `viewSalesPrice`，别的角色与别的资源一行不动。
 * 写入带读到的 revision；重跑不写、revision 不变；声明与已登记动作对不上时整条跳过。
 */
export const TARGET = 'craft';

export interface UpgradeLogger { info(message: string): void }
export interface R019CraftItemsCreateUpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}
export interface R019CraftItemsCreateUpgradeServices {
  readonly authorization: Pick<AppAuthorization, 'permissionSets' | 'compositeResources'>;
}
interface StoredGrantAction {
  action: string;
  policy?: { type: string; scopes?: Record<string, unknown> };
}
interface StoredGrant { resource: { type: string; id: string }; actions: StoredGrantAction[] }
interface StoredSet {
  readonly revision?: string;
  readonly title?: CreatePermissionSetInput['title'];
  readonly grants: CreatePermissionSetInput['grants'];
}

function validate(
  authz: R019CraftItemsCreateUpgradeServices['authorization'],
): string | undefined {
  for (const grant of craftItemsCreateGrants) {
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

/** 已经存在的同一动作要是能展开的有效授权才算已有；带条件但展不开的不算。 */
function hasEffectiveAction(
  authz: R019CraftItemsCreateUpgradeServices['authorization'],
  stored: readonly StoredGrant[],
  candidate: StoredGrant,
  action: StoredGrantAction,
): boolean {
  return stored.some(
    (entry) =>
      entry.resource.type === candidate.resource.type &&
      entry.resource.id === candidate.resource.id &&
      entry.actions.some((have) => {
        if (have.action !== action.action) return false;
        return (
          JSON.stringify(have.policy) === JSON.stringify(action.policy) ||
          authz.compositeResources.validateGrant({
            resource: candidate.resource,
            action: have.action,
            policy: have.policy,
          }) === undefined
        );
      }),
  );
}

async function updateWithRevision(
  authz: R019CraftItemsCreateUpgradeServices['authorization'],
  set: StoredSet,
  grants: CreatePermissionSetInput['grants'],
  logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info(
      `[r019-craft-items-create] ${TARGET}: no revision; refusing to overwrite; nothing written`,
    );
    throw new Error(
      `[r019-craft-items-create] ${TARGET}: permission set has no revision; reload and rerun`,
    );
  }
  try {
    await authz.permissionSets.update(
      TARGET,
      {
        key: TARGET,
        ...(set.title === undefined ? {} : { title: set.title }),
        grants,
      },
      set.revision,
    );
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? `[r019-craft-items-create] ${TARGET}: revision changed since it was read; nothing written; reload and rerun`
        : `[r019-craft-items-create] ${TARGET}: update failed; nothing written; reload and rerun`,
    );
    throw error;
  }
}

export async function upgradeR019CraftItemsCreate(
  services: R019CraftItemsCreateUpgradeServices,
  logger: UpgradeLogger,
): Promise<R019CraftItemsCreateUpgradeReport> {
  const { authorization: authz } = services;
  const problem = validate(authz);
  if (problem !== undefined) {
    logger.info(
      `[r019-craft-items-create] declaration mismatch: ${problem}; nothing written`,
    );
    return {
      targets: [TARGET],
      changed: [],
      unchanged: [],
      missing: [],
      invalid: [TARGET],
    };
  }
  const sets = await authz.permissionSets.list();
  const set = sets.find((entry) => entry.key === TARGET) as StoredSet | undefined;
  if (set === undefined) {
    logger.info(`[r019-craft-items-create] ${TARGET}: role missing; nothing written`);
    return {
      targets: [TARGET],
      changed: [],
      unchanged: [],
      missing: [TARGET],
      invalid: [],
    };
  }
  const stored = structuredClone(set.grants) as unknown as StoredGrant[];
  const candidates = structuredClone(craftItemsCreateGrants) as unknown as StoredGrant[];
  const missing: StoredGrant[] = [];
  for (const candidate of candidates) {
    const absent = candidate.actions.filter(
      (action) => !hasEffectiveAction(authz, stored, candidate, action),
    );
    if (absent.length !== 0) {
      missing.push({ resource: candidate.resource, actions: absent });
    }
  }
  if (missing.length === 0) {
    logger.info(
      `[r019-craft-items-create] ${TARGET}: already has items.create; nothing written`,
    );
    return {
      targets: [TARGET],
      changed: [],
      unchanged: [TARGET],
      missing: [],
      invalid: [],
    };
  }
  await updateWithRevision(
    authz,
    set,
    [...stored, ...missing] as unknown as CreatePermissionSetInput['grants'],
    logger,
  );
  logger.info(`[r019-craft-items-create] ${TARGET}: added items.create`);
  return {
    targets: [TARGET],
    changed: [TARGET],
    unchanged: [],
    missing: [],
    invalid: [],
  };
}

export default class AuthzUpgradeR019CraftItemsCreate extends AppCommand {
  static summary =
    'Give craft the narrow items.create action (create items without prices; existing installations).';

  static description =
    'Seed only runs on new installations. This command adds exactly one grant to craft: items.create on the items resource (create items; basePurchasePrice and baseSalesPrice are rejected for create-only callers and are not part of the grant). Craft keeps its existing items.view and processDocuments grants; items.manage, viewPurchasePrice, viewSalesPrice, every other resource action and every other role are left untouched. It creates no role, writes no user assignment, rewrites no existing grant. Idempotent: a second run writes nothing and leaves the revision alone. Writes carry the revision that was read; a declaration mismatch writes nothing. Reload and rerun after a conflict.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R019CraftItemsCreateUpgradeReport> {
    await this.parse(AuthzUpgradeR019CraftItemsCreate);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      return await upgradeR019CraftItemsCreate(
        {
          authorization: app.container.resolve(
            authorizationToken,
          ) as unknown as R019CraftItemsCreateUpgradeServices['authorization'],
        },
        { info: (message) => this.log(message) },
      );
    });
  }
}
