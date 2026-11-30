import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import {
  FINANCE_TARGET,
  revokeFinanceSalesReturnsPageGrant,
  SALES_RETURNS_PAGE_ID,
  type FinanceSalesReturnsPageRevokeReport,
} from '../../database/main/seeds/202611300009_seed_finance_sales_returns_page_revocation.js';

/**
 * `pnpm nocobase authz upgrade-r020-finance-sales-returns-page-revocation`
 *
 * 只撤财务的 page.salesReturns.access；R-020 给财务的 salesReturns.financeView
 * 一行不动，不建角色、不补用户指派。幂等、带 revision，重跑什么都不写。
 */
export interface UpgradeLogger {
  info(message: string): void;
}
export interface FinanceSalesReturnsPageRevocationServices {
  readonly authorization: Pick<AppAuthorization, 'permissionSets'>;
}
interface StoredSet {
  readonly revision?: string;
  readonly title?: CreatePermissionSetInput['title'];
  readonly grants: CreatePermissionSetInput['grants'];
}

export async function upgradeFinanceSalesReturnsPageRevocation(
  services: FinanceSalesReturnsPageRevocationServices,
  logger: UpgradeLogger,
): Promise<FinanceSalesReturnsPageRevokeReport> {
  const { permissionSets } = services.authorization;
  const set = (await permissionSets.list()).find(
    (entry) => entry.key === FINANCE_TARGET,
  ) as StoredSet | undefined;
  if (set === undefined) {
    logger.info(`[r020-finance-sales-returns] ${FINANCE_TARGET}: role missing; nothing written`);
    return { changed: [], unchanged: [], missing: [FINANCE_TARGET] };
  }
  const result = revokeFinanceSalesReturnsPageGrant(set.grants);
  if (!result.changed) {
    logger.info(`[r020-finance-sales-returns] ${FINANCE_TARGET}: no ${SALES_RETURNS_PAGE_ID} page grant; nothing written`);
    return { changed: [], unchanged: [FINANCE_TARGET], missing: [] };
  }
  if (set.revision === undefined) {
    logger.info(`[r020-finance-sales-returns] ${FINANCE_TARGET}: no revision; refusing to overwrite; nothing written`);
    throw new Error(`[r020-finance-sales-returns] ${FINANCE_TARGET}: permission set has no revision; reload and rerun`);
  }
  try {
    await permissionSets.update(
      FINANCE_TARGET,
      {
        key: FINANCE_TARGET,
        ...(set.title === undefined ? {} : { title: set.title }),
        grants: result.grants as unknown as CreatePermissionSetInput['grants'],
      },
      set.revision,
    );
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? `[r020-finance-sales-returns] ${FINANCE_TARGET}: revision changed since it was read; nothing written`
        : `[r020-finance-sales-returns] ${FINANCE_TARGET}: update failed; nothing written`,
    );
    throw error;
  }
  logger.info(`[r020-finance-sales-returns] ${FINANCE_TARGET}: removed the ${SALES_RETURNS_PAGE_ID} page`);
  return { changed: [FINANCE_TARGET], unchanged: [], missing: [] };
}

export default class AuthzUpgradeR020FinanceSalesReturnsPageRevocation extends AppCommand {
  static summary = 'Remove the sales-returns page entry from finance while keeping its narrow financeView.';

  static description =
    'Seed only runs on new installations. This command removes only the "salesReturns" page access from finance: R-020 gives finance the narrow salesReturns.financeView for receivables, not the full list. It creates no role, assigns no user, touches no business resource grant and writes nothing on a second run. The write carries the revision that was read; reload and rerun after a conflict.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<FinanceSalesReturnsPageRevokeReport> {
    await this.parse(AuthzUpgradeR020FinanceSalesReturnsPageRevocation);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: FinanceSalesReturnsPageRevocationServices = {
        authorization: app.container.resolve(authorizationToken) as unknown as FinanceSalesReturnsPageRevocationServices['authorization'],
      };
      return await upgradeFinanceSalesReturnsPageRevocation(services, {
        info: (message) => this.log(message),
      });
    });
  }
}
