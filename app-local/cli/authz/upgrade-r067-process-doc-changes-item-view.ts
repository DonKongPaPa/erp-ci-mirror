import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import {
  grantItemViewForChanges,
  itemViewGrantForChanges,
  ITEM_VIEW_ROLES_FOR_CHANGES,
  type ItemViewChangesGrantReport,
  type ItemViewChangesGrantResult,
} from '../../database/main/seeds/202611300007_seed_process_doc_changes_item_view_grants.ts';

/**
 * 已有环境没跑 006 种子时：
 * `pnpm nocobase authz upgrade-r067-process-doc-changes-item-view`。
 * 只给四个角色补 items.view 一个只读动作；不建角色、不补用户指派、不碰其他资源。
 * 与种子共用同一纯函数；幂等、带 revision，声明对不上整条跳过、冲突不写。
 */
export interface UpgradeLogger {
  info(message: string): void;
}
export interface ProcessDocChangesItemViewServices {
  readonly authorization: Pick<AppAuthorization, 'permissionSets' | 'compositeResources'>;
}

export function declarationProblem(
  authz: ProcessDocChangesItemViewServices['authorization'],
): string | undefined {
  for (const action of itemViewGrantForChanges.actions) {
    if (!authz.compositeResources.getAction('items', action.action)) {
      return `unknown items action ${action.action}`;
    }
    const problem = authz.compositeResources.validateGrant({
      resource: itemViewGrantForChanges.resource,
      action: action.action,
      policy: action.policy,
    });
    if (problem !== undefined) return problem;
  }
  return undefined;
}

export async function upgradeProcessDocChangesItemView(
  services: ProcessDocChangesItemViewServices,
  logger: UpgradeLogger,
): Promise<ItemViewChangesGrantReport> {
  const { authorization: authz } = services;
  const problem = declarationProblem(authz);
  if (problem !== undefined) {
    logger.info(`[r067-changes-item-view] declaration mismatch: ${problem}; nothing written`);
    return {
      changed: [], unchanged: [], missing: [...ITEM_VIEW_ROLES_FOR_CHANGES],
    };
  }
  const sets = await authz.permissionSets.list();
  const changed: string[] = [];
  const unchanged: string[] = [];
  const missing: string[] = [];
  for (const role of ITEM_VIEW_ROLES_FOR_CHANGES) {
    const set = sets.find((entry) => entry.key === role);
    if (set === undefined) {
      missing.push(role);
      logger.info(`[r067-changes-item-view] ${role}: role missing; nothing written`);
      continue;
    }
    const stored = structuredClone(set.grants) as unknown as Parameters<
      typeof grantItemViewForChanges
    >[0];
    const result: ItemViewChangesGrantResult = grantItemViewForChanges(stored);
    if (!result.changed) {
      unchanged.push(role);
      logger.info(`[r067-changes-item-view] ${role}: already granted; nothing written`);
      continue;
    }
    if (set.revision === undefined) {
      logger.info(
        `[r067-changes-item-view] ${role}: no revision; refusing to overwrite; nothing written`,
      );
      throw new Error(
        `[r067-changes-item-view] ${role}: permission set has no revision; reload and rerun`,
      );
    }
    try {
      await authz.permissionSets.update(
        role,
        { key: role, grants: result.grants as unknown as CreatePermissionSetInput['grants'] },
        set.revision,
      );
    } catch (error) {
      logger.info(
        error instanceof PermissionSetConflictError
          ? `[r067-changes-item-view] ${role}: revision changed since read; nothing written`
          : `[r067-changes-item-view] ${role}: update failed; nothing written`,
      );
      throw error;
    }
    changed.push(role);
    logger.info(`[r067-changes-item-view] ${role}: added items.view`);
  }
  return { changed, unchanged, missing };
}

export default class AuthzUpgradeR067ProcessDocChangesItemView extends AppCommand {
  static summary =
    'Give the four process-document-change viewer roles items.view (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds exactly one read grant (items.view, no price actions) to craft, planning, quality_manager and quality_inspector. It creates no role, assigns no user and touches no other resource. Idempotent: a second run writes nothing and leaves the revision alone. A grant whose declared shape does not match is skipped; the write carries the revision that was read. Reload and rerun after a conflict.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<ItemViewChangesGrantReport> {
    await this.parse(AuthzUpgradeR067ProcessDocChangesItemView);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: ProcessDocChangesItemViewServices = {
        authorization: app.container.resolve(authorizationToken) as unknown as ProcessDocChangesItemViewServices['authorization'],
      };
      return await upgradeProcessDocChangesItemView(services, {
        info: (message) => this.log(message),
      });
    });
  }
}
