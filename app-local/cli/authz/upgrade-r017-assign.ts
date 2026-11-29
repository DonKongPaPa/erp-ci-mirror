import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

/**
 * R-017 管理员指派片：`pnpm nocobase authz upgrade-r017-assign`。
 *
 * seed 只对新建环境生效；已有环境的 root 拿不到新声明的 `approval.assign` 显式授权。
 * 这条命令只给 root 补这一条动作，不建角色、不给别的角色预置、不改 submit / review、
 * 不补用户指派。按「这条授权在不在、能不能展开」判：带条件展不开的同名授权不算，
 * 另加一条正确的。写入带读到的 revision：读到之后有人改过就报错退出、重载重跑，
 * 不覆盖别人的改动。幂等：第二遍什么都不写，revision 也不变。
 */
export const ASSIGN_TARGET = 'root' as const;
export const ASSIGN_RESOURCE = 'approval' as const;
export const ASSIGN_ACTION = 'assign' as const;

export interface UpgradeLogger {
  info(message: string): void;
}

export interface R017AssignUpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}

export interface R017AssignUpgradeServices {
  readonly authorization: Pick<
    AppAuthorization,
    'permissionSets' | 'compositeResources'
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

export function assignGrant(): StoredGrant {
  return {
    resource: { type: 'composite', id: ASSIGN_RESOURCE },
    actions: [{ action: ASSIGN_ACTION }],
  };
}

function validate(
  authz: R017AssignUpgradeServices['authorization'],
  grant: StoredGrant,
): string | undefined {
  if (!authz.compositeResources.getAction(ASSIGN_RESOURCE, ASSIGN_ACTION)) {
    return `unknown ${ASSIGN_RESOURCE} action ${ASSIGN_ACTION}`;
  }
  return authz.compositeResources.validateGrant({
    resource: grant.resource,
    action: ASSIGN_ACTION,
  });
}

/** 展开当前授权，能按声明判到 assign 才算已有；带条件展不开的同名授权不算。 */
function hasEffective(
  authz: R017AssignUpgradeServices['authorization'],
  grants: readonly StoredGrant[],
): boolean {
  return grants.some(
    (grant) =>
      grant.resource.type === 'composite' &&
      grant.resource.id === ASSIGN_RESOURCE &&
      grant.actions.some(
        (entry) =>
          entry.action === ASSIGN_ACTION &&
          authz.compositeResources.validateGrant({
            resource: grant.resource,
            action: ASSIGN_ACTION,
            policy: entry.policy,
          }) === undefined,
      ),
  );
}

async function updateWithRevision(
  authz: R017AssignUpgradeServices['authorization'],
  set: StoredSet,
  grants: CreatePermissionSetInput['grants'],
  logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info('[r017-assign] root: no revision on the stored set; nothing written');
    throw new Error('[r017-assign] root: permission set has no revision; reload and rerun');
  }
  try {
    await authz.permissionSets.update(
      ASSIGN_TARGET,
      { key: ASSIGN_TARGET, ...(set.title === undefined ? {} : { title: set.title }), grants },
      set.revision,
    );
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? '[r017-assign] root: revision changed since it was read; nothing written; reload and rerun'
        : '[r017-assign] root: update failed; nothing written; reload and rerun',
    );
    throw error;
  }
}

export async function upgradeR017Assign(
  services: R017AssignUpgradeServices,
  logger: UpgradeLogger,
): Promise<R017AssignUpgradeReport> {
  const { authorization: authz } = services;
  const sets = await authz.permissionSets.list();
  const report: {
    targets: string[]; changed: string[]; unchanged: string[]; missing: string[]; invalid: string[];
  } = {
    targets: [ASSIGN_TARGET],
    changed: [], unchanged: [], missing: [], invalid: [],
  };
  const set = sets.find((entry) => entry.key === ASSIGN_TARGET);
  if (!set) {
    logger.info('[r017-assign] root: not found; skipped');
    report.missing.push(ASSIGN_TARGET);
    return report;
  }
  const needed = assignGrant();
  const problem = validate(authz, needed);
  if (problem !== undefined) {
    logger.info(`[r017-assign] root: declaration mismatch: ${problem}; nothing written`);
    report.invalid.push(ASSIGN_TARGET);
    return report;
  }
  const grants = structuredClone(set.grants) as unknown as StoredGrant[];
  if (hasEffective(authz, grants)) {
    logger.info('[r017-assign] root: already has approval.assign; nothing written');
    report.unchanged.push(ASSIGN_TARGET);
    return report;
  }
  grants.push(needed);
  await updateWithRevision(authz, set as StoredSet, grants as unknown as CreatePermissionSetInput['grants'], logger);
  logger.info('[r017-assign] root: added approval.assign');
  report.changed.push(ASSIGN_TARGET);
  return report;
}

export default class AuthzUpgradeR017Assign extends AppCommand {
  static summary =
    'Give root the R-017 approval.assign grant (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds only the approval.assign grant to root, and nothing else: no new role, no other role, no change to approval.submit or approval.review, no user assignment. A grant is only added when it cannot be expanded from the current declarations. Idempotent: a second run writes nothing and the revision stays the same. Writes carry the revision that was read, so a concurrent edit is reported instead of overwritten. Reload and rerun after a conflict.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R017AssignUpgradeReport> {
    await this.parse(AuthzUpgradeR017Assign);
    return this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: R017AssignUpgradeServices = {
        authorization:
          app.container.resolve(authorizationToken) as unknown as R017AssignUpgradeServices['authorization'],
      };
      return await upgradeR017Assign(services, {
        info: (message) => this.log(message),
      });
    });
  }
}
