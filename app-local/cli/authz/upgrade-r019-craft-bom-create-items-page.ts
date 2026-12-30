import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import { craftBomCreateItemsPageGrants } from '../../database/main/seeds/202612210001_seed_craft_bom_create_items_page_grants.js';

/**
 * 2026-12-21 体验官小修片 B（R133-02 默认，主会话裁决收窄）的升级步骤：
 * `pnpm nocobase authz upgrade-r019-craft-bom-create-items-page`。
 *
 * seed 只对新建环境生效。已有环境的 craft 缺 `boms.create`（建 BOM）与
 * `page:items:access`（打开物品页；craft 已有 `items.view` 与工艺文件维护权）。
 * 本命令只给 craft 补这两项：不建角色、不写用户指派、不改已有授权、不给
 * `items.manage` / BOM 的 `update`、`void` / 工序管理；别的角色一行不动。
 * 写入带读到的 revision；重跑不写、revision 不变；声明与已登记动作对不上时整条跳过。
 */
export const TARGET = 'craft';

export interface UpgradeLogger { info(message: string): void }
export interface R019CraftBomCreateItemsPageUpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}
export interface R019CraftBomCreateItemsPageUpgradeServices {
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
  authz: R019CraftBomCreateItemsPageUpgradeServices['authorization'],
): string | undefined {
  for (const grant of craftBomCreateItemsPageGrants) {
    for (const action of grant.actions) {
      if (grant.resource.type === 'page') {
        if (action.action !== 'access' || action.policy !== undefined) {
          return `invalid page action ${grant.resource.id}.${action.action}`;
        }
        continue;
      }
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
  authz: R019CraftBomCreateItemsPageUpgradeServices['authorization'],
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
        if (candidate.resource.type === 'page') return have.policy === undefined;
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
  authz: R019CraftBomCreateItemsPageUpgradeServices['authorization'],
  set: StoredSet,
  grants: CreatePermissionSetInput['grants'],
  logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info(
      `[r019-craft-bom-create-items-page] ${TARGET}: no revision; refusing to overwrite; nothing written`,
    );
    throw new Error(
      `[r019-craft-bom-create-items-page] ${TARGET}: permission set has no revision; reload and rerun`,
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
        ? `[r019-craft-bom-create-items-page] ${TARGET}: revision changed since it was read; nothing written; reload and rerun`
        : `[r019-craft-bom-create-items-page] ${TARGET}: update failed; nothing written; reload and rerun`,
    );
    throw error;
  }
}

export async function upgradeR019CraftBomCreateItemsPage(
  services: R019CraftBomCreateItemsPageUpgradeServices,
  logger: UpgradeLogger,
): Promise<R019CraftBomCreateItemsPageUpgradeReport> {
  const { authorization: authz } = services;
  const problem = validate(authz);
  if (problem !== undefined) {
    logger.info(
      `[r019-craft-bom-create-items-page] declaration mismatch: ${problem}; nothing written`,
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
    logger.info(`[r019-craft-bom-create-items-page] ${TARGET}: role missing; nothing written`);
    return {
      targets: [TARGET],
      changed: [],
      unchanged: [],
      missing: [TARGET],
      invalid: [],
    };
  }
  const stored = structuredClone(set.grants) as unknown as StoredGrant[];
  const candidates = structuredClone(
    craftBomCreateItemsPageGrants,
  ) as unknown as StoredGrant[];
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
      `[r019-craft-bom-create-items-page] ${TARGET}: already has all grants; nothing written`,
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
  logger.info(
    `[r019-craft-bom-create-items-page] ${TARGET}: added boms.create and items page access`,
  );
  return {
    targets: [TARGET],
    changed: [TARGET],
    unchanged: [],
    missing: [],
    invalid: [],
  };
}

export default class AuthzUpgradeR019CraftBomCreateItemsPage extends AppCommand {
  static summary =
    'Give craft boms.create and the items page access (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds exactly two grants to craft: boms.create (create a BOM) and the page grant "items" access (open the items page). Craft already holds items.view and processDocuments.maintain; items.manage, BOM update/void, MES operation management and every other role are left untouched. It creates no role, writes no user assignment, rewrites no existing grant. Idempotent: a second run writes nothing and leaves the revision alone. Writes carry the revision that was read; a declaration mismatch writes nothing. Reload and rerun after a conflict.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R019CraftBomCreateItemsPageUpgradeReport> {
    await this.parse(AuthzUpgradeR019CraftBomCreateItemsPage);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      return await upgradeR019CraftBomCreateItemsPage(
        {
          authorization: app.container.resolve(
            authorizationToken,
          ) as unknown as R019CraftBomCreateItemsPageUpgradeServices['authorization'],
        },
        { info: (message) => this.log(message) },
      );
    });
  }
}
