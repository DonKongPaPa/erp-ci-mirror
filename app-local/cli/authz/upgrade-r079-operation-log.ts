import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

/**
 * R-079 升级步骤：`pnpm nocobase authz upgrade-r079-operation-log`。
 *
 * seed 只对新建环境生效；已有环境的 root 拿不到显式写出的 query 授权。这条命令只给
 * root 补一条 `operationLogs.query`，不建角色、不给别的角色加授权、不改价格动作、
 * 不补用户指派。按「这条授权在不在」判：带条件展不开的同名授权不算，另加一条正确的。
 *
 * 写入带读到的 revision：读到之后有人改过 root 就报错退出、重载重跑，不覆盖别人的改动。
 * 幂等：第二遍什么都不写，revision 也不变。
 */
export const OPERATION_LOG_TARGET = 'root' as const;
export const OPERATION_LOG_RESOURCE = 'operationLogs' as const;
export const OPERATION_LOG_ACTION = 'query' as const;

export interface UpgradeLogger {
  info(message: string): void;
}

export interface R079UpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}

export interface R079UpgradeServices {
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

export function queryGrant(): StoredGrant {
  return {
    resource: { type: 'composite', id: OPERATION_LOG_RESOURCE },
    actions: [{ action: OPERATION_LOG_ACTION }],
  };
}

function validate(
  authz: R079UpgradeServices['authorization'],
  grant: StoredGrant,
): string | undefined {
  if (!authz.compositeResources.getAction(grant.resource.id, OPERATION_LOG_ACTION)) {
    return `unknown ${grant.resource.id} action ${OPERATION_LOG_ACTION}`;
  }
  return authz.compositeResources.validateGrant({
    resource: grant.resource,
    action: OPERATION_LOG_ACTION,
  });
}

/** 展开当前授权，能按声明判到 query 才算已有；带条件的同名授权不算。 */
function hasEffective(
  authz: R079UpgradeServices['authorization'],
  grants: readonly StoredGrant[],
): boolean {
  return grants.some(
    (grant) =>
      grant.resource.type === 'composite' &&
      grant.resource.id === OPERATION_LOG_RESOURCE &&
      grant.actions.some(
        (entry) =>
          entry.action === OPERATION_LOG_ACTION &&
          authz.compositeResources.validateGrant({
            resource: grant.resource,
            action: entry.action,
            policy: entry.policy,
          }) === undefined,
      ),
  );
}

async function updateWithRevision(
  authz: R079UpgradeServices['authorization'],
  set: StoredSet,
  grants: CreatePermissionSetInput['grants'],
  logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info('[r079] root: no revision on the stored set; nothing written');
    throw new Error('[r079] root: permission set has no revision; reload and rerun');
  }
  try {
    await authz.permissionSets.update(
      OPERATION_LOG_TARGET,
      { key: OPERATION_LOG_TARGET, ...(set.title === undefined ? {} : { title: set.title }), grants },
      set.revision,
    );
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? '[r079] root: revision changed since it was read; nothing written; reload and rerun'
        : '[r079] root: update failed; nothing written; reload and rerun',
    );
    throw error;
  }
}

export async function upgradeR079OperationLog(
  services: R079UpgradeServices,
  logger: UpgradeLogger,
): Promise<R079UpgradeReport> {
  const { authorization: authz } = services;
  const sets = await authz.permissionSets.list();
  const report: {
    targets: string[]; changed: string[]; unchanged: string[]; missing: string[]; invalid: string[];
  } = {
    targets: [OPERATION_LOG_TARGET],
    changed: [], unchanged: [], missing: [], invalid: [],
  };
  const set = sets.find((entry) => entry.key === OPERATION_LOG_TARGET);
  if (!set) {
    logger.info('[r079] root: not found; skipped');
    report.missing.push(OPERATION_LOG_TARGET);
    return report;
  }
  const needed = queryGrant();
  const problem = validate(authz, needed);
  if (problem !== undefined) {
    logger.info(`[r079] root: declaration mismatch: ${problem}; nothing written`);
    report.invalid.push(OPERATION_LOG_TARGET);
    return report;
  }
  const grants = structuredClone(set.grants) as unknown as StoredGrant[];
  if (hasEffective(authz, grants)) {
    logger.info('[r079] root: already has operationLogs.query; nothing written');
    report.unchanged.push(OPERATION_LOG_TARGET);
    return report;
  }
  grants.push(needed);
  await updateWithRevision(authz, set as StoredSet, grants as unknown as CreatePermissionSetInput['grants'], logger);
  logger.info('[r079] root: added operationLogs.query');
  report.changed.push(OPERATION_LOG_TARGET);
  return report;
}

export default class AuthzUpgradeR079OperationLog extends AppCommand {
  static summary =
    'Give root the R-079 operationLogs.query grant (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds only the operationLogs.query grant to root, and nothing else: no new role, no other role, no price action, no user assignment. A grant is only added when it cannot be expanded from the current declarations. Idempotent: a second run writes nothing and the revision stays the same. Writes carry the revision that was read, so a concurrent edit is reported instead of overwritten. Reload and rerun after a conflict.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R079UpgradeReport> {
    await this.parse(AuthzUpgradeR079OperationLog);
    return this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: R079UpgradeServices = {
        authorization:
          app.container.resolve(authorizationToken) as unknown as R079UpgradeServices['authorization'],
      };
      return await upgradeR079OperationLog(services, {
        info: (message) => this.log(message),
      });
    });
  }
}
