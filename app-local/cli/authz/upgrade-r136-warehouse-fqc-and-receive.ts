import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import {
  warehouseFqcAndReceiveGrant,
  warehouseFqcAndReceiveRoles,
} from '../../database/main/seeds/202612230004_seed_warehouse_fqc_and_receive_grants.js';

/**
 * R-099 设计更正的升级步骤：
 * `pnpm nocobase authz upgrade-r136-warehouse-fqc-and-receive`。
 *
 * seed 只对新建环境生效。已有环境中仓管拿不到一步「完工检验并入库」的新窄动作
 * `workOrders.fqcAndReceive`；本命令只给 warehouse 补这一条授权：不建角色、
 * 不写用户指派、不改已有授权、别的角色一行不动，也不给仓管单独的检验单创建权。
 * 幂等：重跑不写、revision 不变。写入带读到的 revision，读到之后有人改过就报错
 * 退出、重载重跑，不覆盖别人的改动；声明对不上整条跳过。
 */
export const TARGETS = warehouseFqcAndReceiveRoles;
export const GRANT = warehouseFqcAndReceiveGrant;

export interface UpgradeLogger { info(message: string): void }
export interface R136WarehouseFqcAndReceiveUpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}
export interface R136WarehouseFqcAndReceiveUpgradeServices {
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

function validate(
  authz: R136WarehouseFqcAndReceiveUpgradeServices['authorization'],
): string | undefined {
  for (const action of GRANT.actions) {
    if (!authz.compositeResources.getAction(GRANT.resource.id, action.action)) {
      return `unknown ${GRANT.resource.id} action ${action.action}`;
    }
    const problem = authz.compositeResources.validateGrant({
      resource: GRANT.resource,
      action: action.action,
      policy: action.policy,
    });
    if (problem !== undefined) return problem;
  }
  return undefined;
}

/** 已经有同一个动作且能展开的有效授权才算已有。 */
function hasEffectiveAction(
  authz: R136WarehouseFqcAndReceiveUpgradeServices['authorization'],
  stored: readonly StoredGrant[],
  action: StoredGrantAction,
): boolean {
  return stored.some((entry) =>
    entry.resource.type === GRANT.resource.type &&
    entry.resource.id === GRANT.resource.id &&
    entry.actions.some((have) => {
      if (have.action !== action.action) return false;
      return (
        JSON.stringify(have.policy) === JSON.stringify(action.policy) ||
        authz.compositeResources.validateGrant({
          resource: GRANT.resource,
          action: have.action,
          policy: have.policy,
        }) === undefined
      );
    }));
}

async function updateWithRevision(
  authz: R136WarehouseFqcAndReceiveUpgradeServices['authorization'],
  role: string,
  set: StoredSet,
  grants: CreatePermissionSetInput['grants'],
  logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info(
      `[r136-warehouse-fqc-and-receive] ${role}: no revision; refusing to overwrite; nothing written`,
    );
    throw new Error(
      `[r136-warehouse-fqc-and-receive] ${role}: permission set has no revision; reload and rerun`,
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
        ? `[r136-warehouse-fqc-and-receive] ${role}: revision changed since it was read; nothing written; reload and rerun`
        : `[r136-warehouse-fqc-and-receive] ${role}: update failed; nothing written; reload and rerun`,
    );
    throw error;
  }
}

export async function upgradeR136WarehouseFqcAndReceive(
  services: R136WarehouseFqcAndReceiveUpgradeServices,
  logger: UpgradeLogger,
): Promise<R136WarehouseFqcAndReceiveUpgradeReport> {
  const { authorization: authz } = services;
  const problem = validate(authz);
  if (problem !== undefined) {
    logger.info(
      `[r136-warehouse-fqc-and-receive] declaration mismatch: ${problem}; nothing written`,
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
  const changed: string[] = [];
  const unchanged: string[] = [];
  const missing: string[] = [];
  const invalid: string[] = [];
  const candidates = structuredClone(GRANT.actions) as unknown as StoredGrantAction[];
  for (const role of TARGETS) {
    const set = sets.find((entry) => entry.key === role) as StoredSet | undefined;
    if (set === undefined) {
      logger.info(`[r136-warehouse-fqc-and-receive] ${role}: role missing; nothing written`);
      missing.push(role);
      continue;
    }
    const stored = structuredClone(set.grants) as unknown as StoredGrant[];
    const absent = candidates.filter(
      (action) => !hasEffectiveAction(authz, stored, action),
    );
    if (absent.length === 0) {
      logger.info(
        `[r136-warehouse-fqc-and-receive] ${role}: already has workOrders.fqcAndReceive; nothing written`,
      );
      unchanged.push(role);
      continue;
    }
    const grant: StoredGrant = {
      resource: structuredClone(GRANT.resource),
      actions: structuredClone(absent),
    };
    await updateWithRevision(
      authz,
      role,
      set,
      [...stored, grant] as unknown as CreatePermissionSetInput['grants'],
      logger,
    );
    logger.info(`[r136-warehouse-fqc-and-receive] ${role}: added workOrders.fqcAndReceive`);
    changed.push(role);
  }
  return {
    targets: [...TARGETS],
    changed,
    unchanged,
    missing,
    invalid,
  };
}

export default class AuthzUpgradeR136WarehouseFqcAndReceive extends AppCommand {
  static summary =
    'Give warehouse workOrders.fqcAndReceive (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds exactly one narrow action, workOrders.fqcAndReceive, to the warehouse role only for the one-step FQC and receive endpoint: no inspectionOrders.create grant, no other action, no other role, no new role and no user assignment. Existing grants are left untouched. Idempotent: a second run writes nothing and leaves the revision alone. Writes carry the revision that was read; a declaration mismatch writes nothing. Reload and rerun after a conflict.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R136WarehouseFqcAndReceiveUpgradeReport> {
    await this.parse(AuthzUpgradeR136WarehouseFqcAndReceive);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      return await upgradeR136WarehouseFqcAndReceive(
        {
          authorization: app.container.resolve(
            authorizationToken,
          ) as unknown as R136WarehouseFqcAndReceiveUpgradeServices['authorization'],
        },
        { info: (message) => this.log(message) },
      );
    });
  }
}
