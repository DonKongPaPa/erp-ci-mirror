import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import {
  WECHAT_GROUP_ROLES,
  WECHAT_SETTINGS_PAGE_ID,
  wechatGroupGrantsFor,
  type WechatGroupRole,
} from '../../database/main/seeds/202612230005_seed_wechat_group_grants.js';

/**
 * R-001 S1 的升级步骤：`pnpm nocobase authz upgrade-r137-wechat-groups`。
 *
 * 种子只对新建环境生效；已有环境里质量主管、质量员、root 拿不到本片的两个资源
 * 与「微信接入设置」页。这条命令按角色补缺的授权：质量主管与 root 补
 * `fqcWechatGroups` 的 `view`/`manage` 与 `fqcWechatGroupChanges.view`、页面 access；
 * 质量员补 `fqcWechatGroups.view`、`fqcWechatGroupChanges.view` 与页面 access；
 * 不碰别的角色、不建角色、不补用户指派、不改既有授权。幂等：第二遍什么都不写，
 * revision 不变；写入带读到的 revision，读后被改过就报错退出、重载重跑。
 */
export const TARGETS = WECHAT_GROUP_ROLES;

export interface UpgradeLogger {
  info(message: string): void;
}

export interface R137WechatGroupsUpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}

export interface R137WechatGroupsUpgradeServices {
  readonly authorization: Pick<
    AppAuthorization,
    'permissionSets' | 'compositeResources' | 'pages'
  >;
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

function validate(
  authz: R137WechatGroupsUpgradeServices['authorization'],
): string | undefined {
  for (const role of WECHAT_GROUP_ROLES) {
    for (const grant of wechatGroupGrantsFor(role)) {
      if (grant.resource.type !== 'composite') continue;
      for (const action of grant.actions) {
        if (
          !authz.compositeResources.getAction(grant.resource.id, action.action)
        ) {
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
  }
  return undefined;
}

function hasEffectiveAction(
  authz: R137WechatGroupsUpgradeServices['authorization'],
  stored: readonly StoredGrant[],
  resource: { type: string; id: string },
  action: StoredGrantAction,
): boolean {
  return stored.some(
    (entry) =>
      entry.resource.type === resource.type &&
      entry.resource.id === resource.id &&
      entry.actions.some((have) => {
        if (have.action !== action.action) return false;
        return (
          JSON.stringify(have.policy) === JSON.stringify(action.policy) ||
          authz.compositeResources.validateGrant({
            resource,
            action: have.action,
            policy: have.policy,
          }) === undefined
        );
      }),
  );
}

function hasPageAccess(grants: readonly StoredGrant[]): boolean {
  return grants.some(
    (grant) =>
      grant.resource.type === 'page' &&
      grant.resource.id === WECHAT_SETTINGS_PAGE_ID &&
      grant.actions.some(
        (entry) => entry.action === 'access' && entry.policy === undefined,
      ),
  );
}

async function updateWithRevision(
  authz: R137WechatGroupsUpgradeServices['authorization'],
  role: string,
  set: StoredSet,
  grants: CreatePermissionSetInput['grants'],
  logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info(
      `[r137-wechat-groups] ${role}: no revision; refusing to overwrite; nothing written`,
    );
    throw new Error(
      `[r137-wechat-groups] ${role}: permission set has no revision; reload and rerun`,
    );
  }
  try {
    await authz.permissionSets.update(
      role,
      {
        key: role,
        ...(set.title === undefined ? {} : { title: set.title }),
        grants,
      },
      set.revision,
    );
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? `[r137-wechat-groups] ${role}: revision changed since read; nothing written; reload and rerun`
        : `[r137-wechat-groups] ${role}: update failed; nothing written; reload and rerun`,
    );
    throw error;
  }
}

export async function upgradeR137WechatGroups(
  services: R137WechatGroupsUpgradeServices,
  logger: UpgradeLogger,
): Promise<R137WechatGroupsUpgradeReport> {
  const { authorization: authz } = services;
  const problem = validate(authz);
  if (problem !== undefined) {
    logger.info(
      `[r137-wechat-groups] declaration mismatch: ${problem}; nothing written`,
    );
    return {
      targets: [...TARGETS],
      changed: [],
      unchanged: [],
      missing: [],
      invalid: [...TARGETS],
    };
  }
  const sets = await authz.permissionSets.list();
  const report = {
    targets: [...TARGETS],
    changed: [] as string[],
    unchanged: [] as string[],
    missing: [] as string[],
    invalid: [] as string[],
  };
  for (const role of WECHAT_GROUP_ROLES) {
    const set = sets.find((entry) => entry.key === role) as
      StoredSet | undefined;
    if (set === undefined) {
      logger.info(
        `[r137-wechat-groups] ${role}: role missing; nothing written`,
      );
      report.missing.push(role);
      continue;
    }
    const stored = structuredClone(set.grants) as unknown as StoredGrant[];
    const additions: StoredGrant[] = [];
    for (const grant of wechatGroupGrantsFor(role as WechatGroupRole)) {
      if (grant.resource.type === 'page') {
        if (
          grant.resource.id === WECHAT_SETTINGS_PAGE_ID &&
          !hasPageAccess(stored)
        ) {
          additions.push(
            authz.pages.grant(
              WECHAT_SETTINGS_PAGE_ID,
            ) as unknown as StoredGrant,
          );
        }
        continue;
      }
      const actionCandidates = structuredClone(
        grant.actions,
      ) as unknown as StoredGrantAction[];
      const absent = actionCandidates.filter(
        (action) => !hasEffectiveAction(authz, stored, grant.resource, action),
      );
      if (absent.length > 0) {
        additions.push({
          resource: structuredClone(grant.resource),
          actions: absent,
        });
      }
    }
    if (additions.length === 0) {
      logger.info(
        `[r137-wechat-groups] ${role}: already has the WeChat group grants; nothing written`,
      );
      report.unchanged.push(role);
      continue;
    }
    const next = [...stored, ...additions];
    await updateWithRevision(
      authz,
      role,
      set,
      next as unknown as CreatePermissionSetInput['grants'],
      logger,
    );
    logger.info(`[r137-wechat-groups] ${role}: added WeChat group grants`);
    report.changed.push(role);
  }
  return report;
}

export default class AuthzUpgradeR137WechatGroups extends AppCommand {
  static summary =
    'Give quality_manager, quality_inspector and root the R-001 WeChat group grants (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds nothing else: quality_manager and root get fqcWechatGroups.view + manage, fqcWechatGroupChanges.view and the wechatSettings page access; quality_inspector gets only fqcWechatGroups.view, fqcWechatGroupChanges.view and the page access (never manage). Sales, warehouse and every other role are left untouched, no user resource read is granted, no role is created and no user assignment is written. Idempotent: a second run writes nothing and leaves the revision alone. Writes carry the revision that was read; a declaration mismatch writes nothing. Reload and rerun after a conflict.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R137WechatGroupsUpgradeReport> {
    await this.parse(AuthzUpgradeR137WechatGroups);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      return await upgradeR137WechatGroups(
        {
          authorization: app.container.resolve(
            authorizationToken,
          ) as unknown as R137WechatGroupsUpgradeServices['authorization'],
        },
        { info: (message) => this.log(message) },
      );
    });
  }
}
