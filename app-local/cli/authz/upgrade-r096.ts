import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import {
  CUSTOMERS_RESOURCE,
  PARTNER_ACTIONS,
  PURCHASE_PERMISSION_SET,
  SALES_PERMISSION_SET,
  SUPPLIERS_RESOURCE,
  partnerGrant,
} from './upgrade-r014.js';

/**
 * R-096 的升级步骤：`pnpm nocobase authz upgrade-r096`。
 *
 * seed 只对新建环境生效。拆表后 `customers` / `suppliers` 两个复合资源改展开到新集合
 * （businessEntities / customers / suppliers / contacts / customerAddresses），已有环境里
 * 这两个授权若是**按当前声明能展开的**复合授权，就随声明一起生效、不用重写；这条命令补的是
 * 「这个角色还没有这条授权」或「旧授权展开不了」的情形 —— 给 sales 补 customers.*、
 * 给 purchase 补 suppliers.*，每个角色一条授权、三个动作、不带数据范围。
 *
 * 只加不改：已有的、能按当前声明展开的授权原样留着；带条件且展开不了的同名授权
 * 不算「已有」，另加一条正确的。幂等：第二次什么都不写，revision 也不变。
 * 写入带读到的 revision：读到之后有人改过角色就报错退出、重载重跑，不覆盖别人的改动。
 * 写之前按当前声明核对每个动作；任何一个对不上就整个角色跳过、不写库。
 * 本片不动页面授权（页面随第三、四片另补）。
 */
export const TARGETS: Readonly<
  Record<typeof SALES_PERMISSION_SET | typeof PURCHASE_PERMISSION_SET, string>
> = {
  [SALES_PERMISSION_SET]: CUSTOMERS_RESOURCE,
  [PURCHASE_PERMISSION_SET]: SUPPLIERS_RESOURCE,
};

export interface UpgradeLogger {
  info(message: string): void;
}

export interface R096UpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  /** 因为声明对不上而整个跳过的角色。 */
  readonly invalid: readonly string[];
}

export interface R096UpgradeServices {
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

/** 声明核对：动作必须存在，整条授权还得能被服务层展开（新集合都在的话才成立）。 */
function validatePartnerGrant(
  authz: R096UpgradeServices['authorization'],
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
    if (problem !== undefined) {
      return problem;
    }
  }
  return undefined;
}

/** 「已有」必须是三个动作都能按当前声明展开的授权，只看资源名会误判。 */
function hasEffectiveGrant(
  authz: R096UpgradeServices['authorization'],
  grants: readonly StoredGrant[],
  needed: StoredGrant,
): boolean {
  return grants.some((grant) => {
    if (
      grant.resource.type !== needed.resource.type ||
      grant.resource.id !== needed.resource.id
    ) {
      return false;
    }
    return needed.actions.every((entry) =>
      grant.actions.some(
        (candidate) =>
          candidate.action === entry.action &&
          authz.compositeResources.validateGrant({
            resource: grant.resource,
            action: candidate.action,
            policy: candidate.policy,
          }) === undefined,
      ),
    );
  });
}

/** 带上读到的 revision，避免覆盖管理员在角色编辑器里同时做的改动。 */
async function updateWithRevision(
  authz: R096UpgradeServices['authorization'],
  key: string,
  set: StoredSet,
  grants: CreatePermissionSetInput['grants'],
  logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info(`[r096] ${key}: no revision on the stored set; refusing to overwrite; nothing written`);
    throw new Error(`[r096] ${key}: permission set has no revision; reload and rerun`);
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
        ? `[r096] ${key}: 读后被改过（revision changed since it was read）; nothing written; 重载重跑（reload and rerun）`
        : `[r096] ${key}: update failed; nothing written; reload and rerun`,
    );
    throw error;
  }
}

function describe(grants: readonly StoredGrant[]): string {
  return grants
    .filter((grant) =>
      [CUSTOMERS_RESOURCE, SUPPLIERS_RESOURCE].includes(grant.resource.id),
    )
    .flatMap((grant) =>
      grant.actions.map((entry) => `${grant.resource.id}/${entry.action}`),
    )
    .join('; ');
}

export async function upgradeR096(
  services: R096UpgradeServices,
  logger: UpgradeLogger,
): Promise<R096UpgradeReport> {
  const { authorization: authz } = services;
  const sets = await authz.permissionSets.list();
  const changed: string[] = [];
  const unchanged: string[] = [];
  const missing: string[] = [];
  const invalid: string[] = [];

  for (const [key, resource] of Object.entries(TARGETS)) {
    const set = sets.find((entry) => entry.key === key);
    if (!set) {
      missing.push(key);
      logger.info(`[r096] ${key}: not found; skipped`);
      continue;
    }
    logger.info(
      `[r096] ${key} before: ${describe(
        structuredClone(set.grants) as unknown as StoredGrant[],
      )}`,
    );
    const needed = partnerGrant(resource, [...PARTNER_ACTIONS]);
    const problem = validatePartnerGrant(authz, needed);
    if (problem !== undefined) {
      invalid.push(key);
      logger.info(`[r096] ${key}: declaration mismatch: ${problem}; nothing written`);
      continue;
    }
    const grants = structuredClone(set.grants) as unknown as StoredGrant[];
    if (hasEffectiveGrant(authz, grants, needed)) {
      unchanged.push(key);
      logger.info(`[r096] ${key}: already has ${resource} actions; nothing written`);
      continue;
    }
    grants.push(needed);
    await updateWithRevision(
      authz,
      key,
      set as StoredSet,
      grants as unknown as CreatePermissionSetInput['grants'],
      logger,
    );
    const saved = await authz.permissionSets.get(key);
    logger.info(
      `[r096] ${key} after: ${describe(
        structuredClone(saved?.grants ?? []) as unknown as StoredGrant[],
      )}`,
    );
    changed.push(key);
  }

  logger.info(`[r096] added: ${changed.join(',') || '(none)'}`);
  logger.info(
    `[r096] skipped (already current): ${unchanged.join(',') || '(none)'}; ` +
      `missing: ${missing.join(',') || '(none)'}; ` +
      `invalid: ${invalid.join(',') || '(none)'}`,
  );
  return {
    targets: Object.keys(TARGETS),
    changed,
    unchanged,
    missing,
    invalid,
  };
}

export default class AuthzUpgradeR096 extends AppCommand {
  static summary =
    'Give the sales and purchase permission sets their customer and supplier grants over the split partner tables (existing installations).';

  static description =
    'Seed only runs on new installations. After the R-096 table split, customers.view/create/update and suppliers.view/create/update expand to businessEntities, the customer or supplier profile, contacts and customer addresses. Existing grants that expand under the current declaration are left alone; this command adds the grant to sales / purchase when it is missing or can no longer expand. It never adds page grants, touches other roles or rewrites grants that already expand. Idempotent: a second run writes nothing and leaves revisions alone. Writes carry the revision that was read: if someone edits a role in the meantime the command reports that the set was changed after reading and exits without writing; reload and rerun.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R096UpgradeReport> {
    await this.parse(AuthzUpgradeR096);
    return this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: R096UpgradeServices = {
        authorization: app.container.resolve(authorizationToken) as unknown as R096UpgradeServices['authorization'],
      };
      return await upgradeR096(services, { info: (message) => this.log(message) });
    });
  }
}
