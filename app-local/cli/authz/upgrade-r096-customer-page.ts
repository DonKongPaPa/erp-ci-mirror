import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

/**
 * R-096 第三片的页面升级步骤：`pnpm nocobase authz upgrade-r096-customer-page`。
 *
 * 已执行的 `upgrade-r096` 只补业务资源的展开授权，不动页面；页面授权由这一条新命令补。
 * 只给销售角色加一条 `customers` 页面的 access；采购与其余角色默认看不到客户页，
 * root 天然全通。只加不改、不给别的角色加、不建角色、不补用户指派。
 *
 * 幂等只看本条授权在不在：第二次什么都不写、revision 不变；角色不存在整条跳过。
 * 写入带读到的 revision，读到之后有人改过角色就报错退出、重载重跑，不覆盖别人的改动。
 */
export const CUSTOMERS_PAGE_ID = 'customers';
export const TARGETS = ['sales'] as const;

export interface UpgradeLogger {
  info(message: string): void;
}
export interface R096CustomerPageUpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
}
export interface R096CustomerPageUpgradeServices {
  readonly authorization: Pick<AppAuthorization, 'permissionSets' | 'pages'>;
}

interface StoredGrantAction {
  action: string;
  policy?: unknown;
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

/** 「已有」必须是不带 policy 的 access，带条件的页面授权框架不放行。 */
export function hasPageAccess(grants: readonly StoredGrant[]): boolean {
  return grants.some(
    (grant) =>
      grant.resource.type === 'page' &&
      grant.resource.id === CUSTOMERS_PAGE_ID &&
      grant.actions.some(
        (entry) => entry.action === 'access' && entry.policy === undefined,
      ),
  );
}

export async function upgradeR096CustomerPage(
  services: R096CustomerPageUpgradeServices,
  logger: UpgradeLogger,
): Promise<R096CustomerPageUpgradeReport> {
  const { authorization: authz } = services;
  const changed: string[] = [];
  const unchanged: string[] = [];
  const missing: string[] = [];
  const sets = await authz.permissionSets.list();

  for (const target of TARGETS) {
    const set = sets.find((entry) => entry.key === target) as StoredSet | undefined;
    if (set === undefined) {
      logger.info(`[r096-customer-page] ${target}: role missing; nothing written`);
      missing.push(target);
      continue;
    }
    const next = structuredClone(set.grants) as unknown as StoredGrant[];
    if (hasPageAccess(next)) {
      logger.info(
        `[r096-customer-page] ${target}: already has the ${CUSTOMERS_PAGE_ID} page; nothing written`,
      );
      unchanged.push(target);
      continue;
    }
    next.push(authz.pages.grant(CUSTOMERS_PAGE_ID) as unknown as StoredGrant);
    if (set.revision === undefined) {
      logger.info(
        `[r096-customer-page] ${target}: no revision on the stored set; refusing to overwrite; nothing written`,
      );
      throw new Error(`[r096-customer-page] ${target}: permission set has no revision; reload and rerun`);
    }
    try {
      await authz.permissionSets.update(
        target,
        {
          key: target,
          ...(set.title === undefined ? {} : { title: set.title }),
          grants: next as unknown as CreatePermissionSetInput['grants'],
        },
        set.revision,
      );
    } catch (error) {
      logger.info(
        error instanceof PermissionSetConflictError
          ? `[r096-customer-page] ${target}: revision changed since it was read; nothing written`
          : `[r096-customer-page] ${target}: update failed; nothing written`,
      );
      throw error;
    }
    logger.info(`[r096-customer-page] ${target}: added the ${CUSTOMERS_PAGE_ID} page`);
    changed.push(target);
  }

  logger.info(`[r096-customer-page] added: ${changed.join(',') || '(none)'}`);
  return { targets: [...TARGETS], changed, unchanged, missing };
}

export default class AuthzUpgradeR096CustomerPage extends AppCommand {
  static summary = 'Give the sales role the CRM customers page (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds only the "customers" page grant to sales: purchase and every other role are deliberately left out, root is unrestricted. It creates no role, writes no user assignment, rewrites no existing grant, carries the revision it read, and writes nothing on a second run or for a missing role.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R096CustomerPageUpgradeReport> {
    await this.parse(AuthzUpgradeR096CustomerPage);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      return await upgradeR096CustomerPage(
        {
          authorization: app.container.resolve(
            authorizationToken,
          ) as unknown as R096CustomerPageUpgradeServices['authorization'],
        },
        { info: (message) => this.log(message) },
      );
    });
  }
}
