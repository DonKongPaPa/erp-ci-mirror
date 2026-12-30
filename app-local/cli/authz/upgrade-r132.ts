import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

/**
 * R-132 的升级步骤：`pnpm nocobase authz upgrade-r132`。
 *
 * 种子 202612220003_seed_doc_print_customer_grants 只对新建环境生效；已有环境里的销售拿不到两个客户打印动作。这条命令按最窄
 * 粒度只给 sales 补 `docPrintQuotation.print` 与 `docPrintSalesOrder.print`，不碰
 * 别的角色、不补用户指派、不改既有授权。
 * 照 upgrade-r019-* 的规矩：声明对不上整条跳过；已有必须能按当前声明展开才算；
 * 写入带读到的 revision，读到之后有人改过就报错退出、重载重跑，不覆盖别人的改动。
 * 幂等：第二遍什么都不写，revision 也不变。
 */
export const TARGET_ROLE = 'sales';
export interface Requirement {
  readonly resource: string;
  readonly actions: readonly string[];
}
export const REQUIREMENTS: readonly Requirement[] = [
  { resource: 'docPrintQuotation', actions: ['print'] },
  { resource: 'docPrintSalesOrder', actions: ['print'] },
];

export interface UpgradeLogger {
  info(message: string): void;
}

export interface R132UpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}

export interface R132UpgradeServices {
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

/** 与种子文件逐字一致的需要补的授权。 */
export function neededGrants(): StoredGrant[] {
  return REQUIREMENTS.map((requirement) => ({
    resource: { type: 'composite', id: requirement.resource },
    actions: requirement.actions.map((action) => ({ action })),
  }));
}

function validateGrant(
  authz: R132UpgradeServices['authorization'],
  grant: StoredGrant,
): string | undefined {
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
  return undefined;
}

/** 只看能按当前声明展开的授权；带展开不了的条件不算已经补过。 */
function hasEffectiveGrant(
  authz: R132UpgradeServices['authorization'],
  grants: readonly StoredGrant[],
  needed: StoredGrant,
): boolean {
  return grants.some(
    (grant) =>
      grant.resource.type === needed.resource.type &&
      grant.resource.id === needed.resource.id &&
      needed.actions.every((action) =>
        grant.actions.some(
          (entry) =>
            entry.action === action.action &&
            authz.compositeResources.validateGrant({
              resource: grant.resource,
              action: entry.action,
              policy: entry.policy,
            }) === undefined,
        ),
      ),
  );
}

async function updateWithRevision(
  authz: R132UpgradeServices['authorization'],
  key: string,
  set: StoredSet,
  grants: CreatePermissionSetInput['grants'],
  logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info(
      `[r132] ${key}: no revision on the stored set; refusing to overwrite; nothing written`,
    );
    throw new Error(
      `[r132] ${key}: permission set has no revision; reload and rerun`,
    );
  }
  try {
    await authz.permissionSets.update(
      key,
      { key, ...(set.title === undefined ? {} : { title: set.title }), grants },
      set.revision,
    );
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? `[r132] ${key}: 读后被改过（revision changed since it was read）; nothing written; 重载重跑（reload and rerun）`
        : `[r132] ${key}: update failed; nothing written; reload and rerun`,
    );
    throw error;
  }
}

function describe(grants: readonly StoredGrant[]): string {
  return grants
    .filter((grant) =>
      REQUIREMENTS.some((one) => one.resource === grant.resource.id),
    )
    .flatMap((grant) =>
      grant.actions.map((action) => `${grant.resource.id}/${action.action}`),
    )
    .join('; ');
}

export async function upgradeR132(
  services: R132UpgradeServices,
  logger: UpgradeLogger,
): Promise<R132UpgradeReport> {
  const { authorization: authz } = services;
  const sets = await authz.permissionSets.list();
  const set = sets.find((entry) => entry.key === TARGET_ROLE);
  const report = {
    targets: [TARGET_ROLE],
    changed: [] as string[],
    unchanged: [] as string[],
    missing: [] as string[],
    invalid: [] as string[],
  };
  if (!set) {
    logger.info(`[r132] ${TARGET_ROLE}: not found; skipped`);
    report.missing.push(TARGET_ROLE);
    return report;
  }
  const needed = neededGrants();
  const problem = needed
    .map((grant) => validateGrant(authz, grant))
    .find((value) => value !== undefined);
  if (problem !== undefined) {
    logger.info(
      `[r132] ${TARGET_ROLE}: declaration mismatch: ${problem}; nothing written`,
    );
    report.invalid.push(TARGET_ROLE);
    return report;
  }
  const grants = structuredClone(set.grants) as unknown as StoredGrant[];
  logger.info(`[r132] ${TARGET_ROLE} before: ${describe(grants)}`);
  const additions = needed.filter(
    (grant) => !hasEffectiveGrant(authz, grants, grant),
  );
  if (additions.length === 0) {
    logger.info(
      `[r132] ${TARGET_ROLE}: already has both customer print grants; nothing written`,
    );
    report.unchanged.push(TARGET_ROLE);
    return report;
  }
  grants.push(...additions);
  await updateWithRevision(
    authz,
    TARGET_ROLE,
    set as StoredSet,
    grants as unknown as CreatePermissionSetInput['grants'],
    logger,
  );
  const saved = await authz.permissionSets.get(TARGET_ROLE);
  logger.info(
    `[r132] ${TARGET_ROLE} after: ${describe(
      structuredClone(saved?.grants ?? []) as unknown as StoredGrant[],
    )}`,
  );
  report.changed.push(TARGET_ROLE);
  return report;
}

export default class AuthzUpgradeR132 extends AppCommand {
  static summary =
    'Give sales the R-132 customer document print grants (quotation and sales order) on existing installations.';

  static description =
    'The 202612220003 seed only runs on new installations. This command grants docPrintQuotation.print and docPrintSalesOrder.print to sales and nothing else: no warehouse, purchase or planning grant, no other action, no user assignment. Effective grants are left exactly as they are; a conditional grant that cannot expand does not count as already granted. Idempotent: a second run writes nothing and leaves the revision alone. Writes carry the revision that was read, so a concurrent edit is reported instead of overwritten. Reload and rerun after a conflict.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R132UpgradeReport> {
    await this.parse(AuthzUpgradeR132);
    return this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: R132UpgradeServices = {
        authorization: app.container.resolve(
          authorizationToken,
        ) as unknown as R132UpgradeServices['authorization'],
      };
      return await upgradeR132(services, {
        info: (message) => this.log(message),
      });
    });
  }
}
