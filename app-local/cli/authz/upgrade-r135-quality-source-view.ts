import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

/**
 * R-003 的升级步骤：`pnpm nocobase authz upgrade-r135-quality-source-view`。
 *
 * 种子 202612230002_seed_quality_source_view_grants 只对新建环境生效；已有环境里的
 * quality_manager 与 quality_inspector 拿不到三个来源单据窄读动作。这条命令按最窄
 * 粒度只补 `salesOrders.qualitySourceView`、`receivableRecons.qualitySourceView`、
 * `salesReturns.qualitySourceView`，不碰别的角色、不建角色、不补用户指派、不改既有
 * 授权。照 upgrade-r132 / upgrade-r133 的规矩：声明对不上整条跳过；已有必须能按当前
 * 声明展开才算；写入带读到的 revision，读到之后有人改过就报错退出、重载重跑，不覆盖
 * 别人的改动。幂等：第二遍什么都不写，revision 也不变。
 */
export const TARGET_ROLES = ['quality_manager', 'quality_inspector'] as const;

export interface Requirement {
  readonly resource: string;
  readonly actions: readonly string[];
}

export const REQUIREMENTS: readonly Requirement[] = [
  { resource: 'salesOrders', actions: ['qualitySourceView'] },
  { resource: 'receivableRecons', actions: ['qualitySourceView'] },
  { resource: 'salesReturns', actions: ['qualitySourceView'] },
];

export interface UpgradeLogger {
  info(message: string): void;
}

export interface R135QualitySourceViewUpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}

export interface R135QualitySourceViewUpgradeServices {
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
  authz: R135QualitySourceViewUpgradeServices['authorization'],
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
  authz: R135QualitySourceViewUpgradeServices['authorization'],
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
  authz: R135QualitySourceViewUpgradeServices['authorization'],
  key: string,
  set: StoredSet,
  grants: CreatePermissionSetInput['grants'],
  logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info(
      `[r135-quality-source-view] ${key}: no revision on the stored set; refusing to overwrite; nothing written`,
    );
    throw new Error(
      `[r135-quality-source-view] ${key}: permission set has no revision; reload and rerun`,
    );
  }
  try {
    await authz.permissionSets.update(
      key,
      {
        key,
        ...(set.title === undefined ? {} : { title: set.title }),
        grants,
      },
      set.revision,
    );
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? `[r135-quality-source-view] ${key}: 读后被改过（revision changed since it was read）; nothing written; 重载重跑（reload and rerun）`
        : `[r135-quality-source-view] ${key}: update failed; nothing written; reload and rerun`,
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

export async function upgradeR135QualitySourceView(
  services: R135QualitySourceViewUpgradeServices,
  logger: UpgradeLogger,
): Promise<R135QualitySourceViewUpgradeReport> {
  const { authorization: authz } = services;
  const report = {
    targets: [...TARGET_ROLES],
    changed: [] as string[],
    unchanged: [] as string[],
    missing: [] as string[],
    invalid: [] as string[],
  };
  const needed = neededGrants();
  const problem = needed
    .map((grant) => validateGrant(authz, grant))
    .find((value) => value !== undefined);
  if (problem !== undefined) {
    logger.info(
      `[r135-quality-source-view] declaration mismatch: ${problem}; nothing written`,
    );
    report.invalid.push(...TARGET_ROLES);
    return report;
  }
  const sets = await authz.permissionSets.list();
  for (const role of TARGET_ROLES) {
    const set = sets.find((entry) => entry.key === role) as
      StoredSet | undefined;
    if (!set) {
      logger.info(`[r135-quality-source-view] ${role}: not found; skipped`);
      report.missing.push(role);
      continue;
    }
    const grants = structuredClone(set.grants) as unknown as StoredGrant[];
    logger.info(
      `[r135-quality-source-view] ${role} before: ${describe(grants)}`,
    );
    const additions = needed.filter(
      (grant) => !hasEffectiveGrant(authz, grants, grant),
    );
    if (additions.length === 0) {
      logger.info(
        `[r135-quality-source-view] ${role}: already has the three source view grants; nothing written`,
      );
      report.unchanged.push(role);
      continue;
    }
    grants.push(...additions);
    await updateWithRevision(
      authz,
      role,
      set,
      grants as unknown as CreatePermissionSetInput['grants'],
      logger,
    );
    const saved = await authz.permissionSets.get(role);
    logger.info(
      `[r135-quality-source-view] ${role} after: ${describe(
        structuredClone(saved?.grants ?? []) as unknown as StoredGrant[],
      )}`,
    );
    report.changed.push(role);
  }
  return report;
}

export default class AuthzUpgradeR135QualitySourceView extends AppCommand {
  static summary =
    'Give the two quality roles the R-003 qualitySourceView read-only source-document grants (salesOrders, receivableRecons, salesReturns).';

  static description =
    'The 202612230002 seed only runs on new installations. This command grants qualitySourceView on salesOrders, receivableRecons and salesReturns to quality_manager and quality_inspector and nothing else: no page grant, no full document view, no other role, no new role, no user assignment. Effective grants are left exactly as they are; a conditional grant that cannot expand does not count as already granted. Idempotent: a second run writes nothing and leaves the revision alone. Writes carry the revision that was read, so a concurrent edit is reported instead of overwritten. Reload and rerun after a conflict.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R135QualitySourceViewUpgradeReport> {
    await this.parse(AuthzUpgradeR135QualitySourceView);
    return this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: R135QualitySourceViewUpgradeServices = {
        authorization: app.container.resolve(
          authorizationToken,
        ) as unknown as R135QualitySourceViewUpgradeServices['authorization'],
      };
      return await upgradeR135QualitySourceView(services, {
        info: (message) => this.log(message),
      });
    });
  }
}
