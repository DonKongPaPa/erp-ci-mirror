import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import {
  AFTER_SALES_GRANTS,
  AFTER_SALES_PERMISSION_SET,
  AFTER_SALES_TITLE,
} from '../../database/main/seeds/202612200001_seed_after_sales_role.js';

/**
 * R-028 售后加片的升级步骤：`pnpm nocobase authz upgrade-r028-after-sales`。
 *
 * 已有环境建 after_sales 角色，只给它客户页（customers）与客户资源上的只读
 * 联系方式窄动作 customers.viewContacts。角色已存在时只补缺的那几条，不重写管理员
 * 已有的授权；销售、采购与其它角色一行不动；不补用户指派、不建别的角色。
 * 幂等：第二次什么都不写、revision 不变。写入带读到的 revision；声明对不上整条跳过。
 */
export const TARGETS = [AFTER_SALES_PERMISSION_SET] as const;

export interface UpgradeLogger {
  info(message: string): void;
}

export interface R028AfterSalesUpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly created: readonly string[];
  readonly unchanged: readonly string[];
  readonly invalid: readonly string[];
}

export interface R028AfterSalesUpgradeServices {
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

function declarationProblem(
  authz: R028AfterSalesUpgradeServices['authorization'],
): string | undefined {
  for (const candidate of AFTER_SALES_GRANTS) {
    if (candidate.resource.type !== 'composite') continue;
    for (const action of candidate.actions) {
      if (!authz.compositeResources.getAction(candidate.resource.id, action.action)) {
        return `unknown ${candidate.resource.id} action ${action.action}`;
      }
      const problem = authz.compositeResources.validateGrant({
        resource: candidate.resource,
        action: action.action,
        policy: action.policy,
      });
      if (problem !== undefined) return problem;
    }
  }
  return undefined;
}

function hasGrant(
  authz: R028AfterSalesUpgradeServices['authorization'],
  stored: readonly StoredGrant[],
  candidate: StoredGrant,
): boolean {
  return stored.some((entry) => {
    if (
      entry.resource.type !== candidate.resource.type ||
      entry.resource.id !== candidate.resource.id
    ) {
      return false;
    }
    return candidate.actions.every((wanted) =>
      entry.actions.some((have) => {
        if (have.action !== wanted.action) return false;
        if (candidate.resource.type === 'page') return have.policy === undefined;
        return authz.compositeResources.validateGrant({
          resource: candidate.resource,
          action: have.action,
          policy: have.policy,
        }) === undefined;
      }),
    );
  });
}

async function updateWithRevision(
  authz: R028AfterSalesUpgradeServices['authorization'],
  set: StoredSet,
  grants: CreatePermissionSetInput['grants'],
  logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info(
      `[r028-after-sales] ${AFTER_SALES_PERMISSION_SET}: no revision; refusing to overwrite; nothing written`,
    );
    throw new Error(
      `[r028-after-sales] ${AFTER_SALES_PERMISSION_SET}: permission set has no revision; reload and rerun`,
    );
  }
  try {
    await authz.permissionSets.update(
      AFTER_SALES_PERMISSION_SET,
      {
        key: AFTER_SALES_PERMISSION_SET,
        ...(set.title === undefined ? {} : { title: set.title }),
        grants,
      },
      set.revision,
    );
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? `[r028-after-sales] ${AFTER_SALES_PERMISSION_SET}: revision changed since read; nothing written; reload and rerun`
        : `[r028-after-sales] ${AFTER_SALES_PERMISSION_SET}: update failed; nothing written; reload and rerun`,
    );
    throw error;
  }
}

export async function upgradeR028AfterSales(
  services: R028AfterSalesUpgradeServices,
  logger: UpgradeLogger,
): Promise<R028AfterSalesUpgradeReport> {
  const { authorization: authz } = services;
  const changed: string[] = [];
  const created: string[] = [];
  const unchanged: string[] = [];
  const invalid: string[] = [];
  const sets = await authz.permissionSets.list();

  const problem = declarationProblem(authz);
  if (problem !== undefined) {
    logger.info(
      `[r028-after-sales] ${AFTER_SALES_PERMISSION_SET}: declaration mismatch: ${problem}; nothing written`,
    );
    return {
      targets: [...TARGETS],
      changed,
      created,
      unchanged,
      invalid: [AFTER_SALES_PERMISSION_SET],
    };
  }

  const needed = AFTER_SALES_GRANTS as unknown as StoredGrant[];
  const set = sets.find((entry) => entry.key === AFTER_SALES_PERMISSION_SET);
  if (set === undefined) {
    await authz.permissionSets.create({
      key: AFTER_SALES_PERMISSION_SET,
      title: AFTER_SALES_TITLE,
      grants: AFTER_SALES_GRANTS as unknown as CreatePermissionSetInput['grants'],
    });
    logger.info('[r028-after-sales] after_sales: role created with the declared grants');
    created.push(AFTER_SALES_PERMISSION_SET);
    return { targets: [...TARGETS], changed, created, unchanged, invalid };
  }

  const stored = structuredClone(set.grants) as unknown as StoredGrant[];
  const absent = needed.filter((candidate) => !hasGrant(authz, stored, candidate));
  if (absent.length === 0) {
    logger.info('[r028-after-sales] after_sales: already has all grants; nothing written');
    unchanged.push(AFTER_SALES_PERMISSION_SET);
    return { targets: [...TARGETS], changed, created, unchanged, invalid };
  }
  const grants = [...stored, ...absent] as unknown as CreatePermissionSetInput['grants'];
  await updateWithRevision(authz, set as StoredSet, grants, logger);
  logger.info('[r028-after-sales] after_sales: added the missing grant(s)');
  changed.push(AFTER_SALES_PERMISSION_SET);
  return { targets: [...TARGETS], changed, created, unchanged, invalid };
}

export default class AuthzUpgradeR028AfterSales extends AppCommand {
  static summary =
    'Create the after_sales role with the narrow customer contacts read and the customers page (existing installations).';

  static description =
    'Seed only runs on new installations. This command creates the after_sales role when missing and gives it only the customers page and the narrow read action customers.viewContacts (customer id, code, name, contacts name/title/phone/email and addresses address). It never grants customers.view, create, update, options or financeLedgerView, never touches suppliers, returns, other pages or other roles (sales and purchase are left unchanged), creates no user assignment, and does not rewrite grants the role already has. Idempotent: a second run writes nothing and leaves the revision alone. Writes carry the revision that was read. Reload and rerun after a conflict or a declaration mismatch.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R028AfterSalesUpgradeReport> {
    await this.parse(AuthzUpgradeR028AfterSales);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      return await upgradeR028AfterSales(
        {
          authorization: app.container.resolve(
            authorizationToken,
          ) as unknown as R028AfterSalesUpgradeServices['authorization'],
        },
        { info: (message) => this.log(message) },
      );
    });
  }
}
