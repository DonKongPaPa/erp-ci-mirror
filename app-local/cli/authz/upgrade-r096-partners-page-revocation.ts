import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import {
  PARTNERS_PAGE_ID,
  PARTNERS_PAGE_TARGETS,
  revokePartnersPageGrant,
} from '../../database/main/seeds/202611300004_seed_partners_page_revocation.js';

/**
 * R-096 第五片之二：`pnpm nocobase authz upgrade-r096-partners-page-revocation`。
 *
 * 旧页面路由已删，已执行种子写进销售 / 采购的页面授权还在；这条命令只撤这一条。
 * 不改业务资源授权、不给别的角色加、不建角色、不补用户指派；重跑什么都不写。
 * 写入带读到的 revision，读到之后有人改过角色就报错退出、重载重跑，不覆盖别人的改动。
 */
export interface UpgradeLogger {
  info(message: string): void;
}
export interface PartnersPageRevocationReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
}
export interface PartnersPageRevocationServices {
  readonly authorization: Pick<AppAuthorization, 'permissionSets'>;
}

interface StoredSet {
  readonly revision?: string;
  readonly title?: CreatePermissionSetInput['title'];
  readonly grants: CreatePermissionSetInput['grants'];
}

export async function upgradeR096PartnersPageRevocation(
  services: PartnersPageRevocationServices,
  logger: UpgradeLogger,
): Promise<PartnersPageRevocationReport> {
  const { permissionSets } = services.authorization;
  const changed: string[] = [];
  const unchanged: string[] = [];
  const missing: string[] = [];
  const sets = await permissionSets.list();

  for (const target of PARTNERS_PAGE_TARGETS) {
    const set = sets.find((entry) => entry.key === target) as StoredSet | undefined;
    if (set === undefined) {
      logger.info(`[r096-partners-page-revocation] ${target}: role missing; nothing written`);
      missing.push(target);
      continue;
    }
    const result = revokePartnersPageGrant(set.grants);
    if (!result.changed) {
      logger.info(
        `[r096-partners-page-revocation] ${target}: no ${PARTNERS_PAGE_ID} page grant; nothing written`,
      );
      unchanged.push(target);
      continue;
    }
    if (set.revision === undefined) {
      logger.info(
        `[r096-partners-page-revocation] ${target}: no revision on the stored set; refusing to overwrite; nothing written`,
      );
      throw new Error(
        `[r096-partners-page-revocation] ${target}: permission set has no revision; reload and rerun`,
      );
    }
    try {
      await permissionSets.update(
        target,
        {
          key: target,
          ...(set.title === undefined ? {} : { title: set.title }),
          grants: result.grants as unknown as CreatePermissionSetInput['grants'],
        },
        set.revision,
      );
    } catch (error) {
      logger.info(
        error instanceof PermissionSetConflictError
          ? `[r096-partners-page-revocation] ${target}: revision changed since it was read; nothing written`
          : `[r096-partners-page-revocation] ${target}: update failed; nothing written`,
      );
      throw error;
    }
    logger.info(`[r096-partners-page-revocation] ${target}: removed the ${PARTNERS_PAGE_ID} page`);
    changed.push(target);
  }

  logger.info(`[r096-partners-page-revocation] removed for: ${changed.join(',') || '(none)'}`);
  return { targets: [...PARTNERS_PAGE_TARGETS], changed, unchanged, missing };
}

export default class AuthzUpgradeR096PartnersPageRevocation extends AppCommand {
  static summary = 'Remove the retired partners page grant from the sales and purchase roles.';

  static description =
    'Seed only runs on new installations. This command removes only the "partners" page access from sales and purchase, leaves every other grant untouched, creates no role and writes nothing on a second run or for a missing role.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<PartnersPageRevocationReport> {
    await this.parse(AuthzUpgradeR096PartnersPageRevocation);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      return await upgradeR096PartnersPageRevocation(
        {
          authorization: app.container.resolve(
            authorizationToken,
          ) as unknown as PartnersPageRevocationServices['authorization'],
        },
        { info: (message) => this.log(message) },
      );
    });
  }
}
