import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';
import { databaseManagerToken, type DatabaseConnection } from '@nocobase/db';

import {
  listGrantRevocations,
  type LedgerQuery,
} from '../../server/grant-revocation-ledger.ts';

import {
  FOLLOWUP_TARGETS,
  grantFollowupGrants,
  type FollowupGrantReport,
  type FollowupGrantResult,
} from '../../database/main/seeds/202611300006_seed_followup_grants.ts';

/**
 * `pnpm nocobase authz upgrade-r017-followup-grants`。
 *
 * 不扩展 `upgrade-r017-dept-manager-requests`：那条命令钉住的是「只给 dept_manager 两条」
 * 的契约，扩展会改它的声明、报告与守门测试，也让不同片的授权互相牵连。新命令与种子共用
 * 同一纯函数，角色各写各的，和 #516 的命令乱序重放终态一致。
 */
export interface UpgradeLogger {
  info(message: string): void;
}
export interface R017FollowupServices {
  readonly authorization: Pick<AppAuthorization, 'permissionSets' | 'compositeResources'>;
  readonly connection: DatabaseConnection;
}

/** 所有补的都是 composite 动作，逐条按当前声明核对后才写。 */
export function declarationProblem(
  authz: R017FollowupServices['authorization'],
): string | undefined {
  for (const target of FOLLOWUP_TARGETS) {
    for (const grant of target.grants) {
      if (grant.resource.type !== 'composite') continue;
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
    }
  }
  return undefined;
}

export async function upgradeR017FollowupGrants(
  services: R017FollowupServices,
  logger: UpgradeLogger,
): Promise<FollowupGrantReport> {
  const { authorization: authz } = services;
  const problem = declarationProblem(authz);
  if (problem !== undefined) {
    logger.info(`[r017-followup] declaration mismatch: ${problem}; nothing written`);
    return {
      changed: [],
      unchanged: [],
      missing: FOLLOWUP_TARGETS.map((target) => target.key),
    };
  }
  const sets = await authz.permissionSets.list();
  const changed: string[] = [];
  const unchanged: string[] = [];
  const missing: string[] = [];
  for (const target of FOLLOWUP_TARGETS) {
    const set = sets.find((entry) => entry.key === target.key);
    if (set === undefined) {
      logger.info(`[r017-followup] ${target.key}: role missing; nothing written`);
      missing.push(target.key);
      continue;
    }
    const stored = structuredClone(set.grants) as unknown as Parameters<
      typeof grantFollowupGrants
    >[1];
    const result: FollowupGrantResult = grantFollowupGrants(
      target.key,
      stored,
      await listGrantRevocations(services.connection.query as unknown as LedgerQuery),
    );
    if (!result.changed) {
      logger.info(`[r017-followup] ${target.key}: already granted; nothing written`);
      unchanged.push(target.key);
      continue;
    }
    if (set.revision === undefined) {
      logger.info(
        `[r017-followup] ${target.key}: no revision; refusing to overwrite; nothing written`,
      );
      throw new Error(
        `[r017-followup] ${target.key}: permission set has no revision; reload and rerun`,
      );
    }
    try {
      await authz.permissionSets.update(
        target.key,
        {
          key: target.key,
          grants: result.grants as unknown as CreatePermissionSetInput['grants'],
        },
        set.revision,
      );
    } catch (error) {
      logger.info(
        error instanceof PermissionSetConflictError
          ? `[r017-followup] ${target.key}: revision changed since read; nothing written`
          : `[r017-followup] ${target.key}: update failed; nothing written`,
      );
      throw error;
    }
    logger.info(`[r017-followup] ${target.key}: ${result.added.join(', ')}`);
    changed.push(target.key);
  }
  return { changed, unchanged, missing };
}

export default class AuthzUpgradeR017FollowupGrants extends AppCommand {
  static summary =
    'Fill the dept-manager view, purchase-request writes and the items dropdown read (existing installations).';

  static description =
    'Seed only runs on new installations. Adds exactly four grants: dept_manager gets purchaseRequests.view scoped to own records; purchase gets purchaseRequests create/update/submit/void scoped to own records while keeping its existing view of all records and the shortage convert; planning, dept_manager and staff get composite items.view for the purchase-request item dropdown, with no page access and no price actions. Staff item view was later revoked because staff cannot open the purchase-request form; the revocation ledger is respected so it is never added back. Creates no role, assigns no user and touches no other grant. Idempotent: a second run writes nothing and leaves revisions alone. A grant whose declared shape was changed by an administrator is skipped; writes carry the revision that was read, so a concurrent edit is reported instead of overwritten.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<FollowupGrantReport> {
    await this.parse(AuthzUpgradeR017FollowupGrants);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: R017FollowupServices = {
        authorization: app.container.resolve(
          authorizationToken,
        ) as unknown as R017FollowupServices['authorization'],
        connection: app.container.resolve(databaseManagerToken).connection(),
      };
      return await upgradeR017FollowupGrants(services, {
        info: (message) => this.log(message),
      });
    });
  }
}
