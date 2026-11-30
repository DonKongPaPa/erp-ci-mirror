import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';
import { databaseManagerToken, type DatabaseConnection } from '@nocobase/db';

import {
  markGrantRevoked,
  type LedgerQuery,
} from '../../server/grant-revocation-ledger.ts';
import {
  REVOKE_ACTION,
  REVOKE_RESOURCE,
  REVOKE_ROLE,
  revokeStaffItemView,
  type StaffItemViewRevocationReport,
  type StaffItemViewRevocationResult,
} from '../../database/main/seeds/202611300010_seed_staff_item_view_revocation.js';

/**
 * `pnpm nocobase authz upgrade-r017-revoke-staff-item-view`。
 *
 * 只撤 staff 的 items.view 并记撤销账本；planning / dept_manager / purchase 一行不动。
 * 与种子共用同一纯函数，写带 revision；撤销标记先写，重复跑不覆盖别人的改动。
 */
export interface UpgradeLogger {
  info(message: string): void;
}
export interface R017RevokeStaffItemViewServices {
  readonly authorization: Pick<AppAuthorization, 'permissionSets'>;
  readonly connection: DatabaseConnection;
}

export async function upgradeR017RevokeStaffItemView(
  services: R017RevokeStaffItemViewServices,
  logger: UpgradeLogger,
): Promise<StaffItemViewRevocationReport> {
  const sets = await services.authorization.permissionSets.list();
  const set = sets.find((entry) => entry.key === REVOKE_ROLE);
  if (set === undefined) {
    logger.info(`[r017-revoke-item-view] ${REVOKE_ROLE}: role missing; nothing written`);
    return { changed: [], unchanged: [], missing: [REVOKE_ROLE] };
  }
  await markGrantRevoked(
    services.connection.query as unknown as LedgerQuery,
    REVOKE_ROLE, REVOKE_RESOURCE, REVOKE_ACTION,
  );
  const stored = structuredClone(set.grants) as unknown as Parameters<
    typeof revokeStaffItemView
  >[0];
  const result: StaffItemViewRevocationResult = revokeStaffItemView(stored);
  if (!result.changed) {
    logger.info(`[r017-revoke-item-view] ${REVOKE_ROLE}: already absent; nothing written`);
    return { changed: [], unchanged: [REVOKE_ROLE], missing: [] };
  }
  if (set.revision === undefined) {
    logger.info(
      `[r017-revoke-item-view] ${REVOKE_ROLE}: no revision; refusing to overwrite; nothing written`,
    );
    throw new Error(
      `[r017-revoke-item-view] ${REVOKE_ROLE}: permission set has no revision; reload and rerun`,
    );
  }
  try {
    await services.authorization.permissionSets.update(
      REVOKE_ROLE,
      {
        key: REVOKE_ROLE,
        grants: result.grants as unknown as CreatePermissionSetInput['grants'],
      },
      set.revision,
    );
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? `[r017-revoke-item-view] ${REVOKE_ROLE}: revision changed since read; nothing written`
        : `[r017-revoke-item-view] ${REVOKE_ROLE}: update failed; nothing written`,
    );
    throw error;
  }
  logger.info(`[r017-revoke-item-view] ${REVOKE_ROLE}: ${REVOKE_RESOURCE}.${REVOKE_ACTION} revoked`);
  return { changed: [REVOKE_ROLE], unchanged: [], missing: [] };
}

export default class AuthzUpgradeR017RevokeStaffItemView extends AppCommand {
  static summary =
    'Remove the unused items.view grant from staff (existing installations).';

  static description =
    'After the purchase-request initiator scope was narrowed, staff cannot open the purchase-request form, so the item dropdown read added to staff has no use. This command removes exactly that one grant and records a revocation marker so upgrade-r017-followup-grants does not add it back. Planning, dept_manager and purchase keep their item read. No other role, resource or action is touched. Creates no role and writes no user assignment. Idempotent and revision-guarded.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<StaffItemViewRevocationReport> {
    await this.parse(AuthzUpgradeR017RevokeStaffItemView);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: R017RevokeStaffItemViewServices = {
        authorization: app.container.resolve(
          authorizationToken,
        ) as unknown as R017RevokeStaffItemViewServices['authorization'],
        connection: app.container.resolve(databaseManagerToken).connection(),
      };
      return await upgradeR017RevokeStaffItemView(services, {
        info: (message) => this.log(message),
      });
    });
  }
}
