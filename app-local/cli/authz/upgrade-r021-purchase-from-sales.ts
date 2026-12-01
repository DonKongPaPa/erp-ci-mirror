import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import { purchaseOptionsGrant } from '../../database/main/seeds/202612010021_seed_purchase_from_sales.js';

/**
 * R-021 条目 8：`pnpm nocobase authz upgrade-r021-purchase-from-sales`。
 *
 * 已执行的 `upgrade-r021` 系列不包含这个动作。新命令只给采购角色补
 * `salesOrders.purchaseOptions`：销售与其余角色不动，root 天然全通；
 * 不建角色、不写用户指派、不改既有授权。
 * 幂等只看本条授权在不在；角色不存在整条跳过；写入带读到的 revision，
 * 读到之后有人改过角色就报冲突、重载重跑。
 */
export const TARGETS = ['purchase'] as const;

export interface UpgradeLogger {
  info(message: string): void;
}
export interface R021PurchaseFromSalesReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
}
export interface R021PurchaseFromSalesServices {
  readonly authorization: Pick<AppAuthorization, 'permissionSets' | 'compositeResources'>;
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

export function hasPurchaseOptions(grants: readonly StoredGrant[]): boolean {
  return grants.some(
    (grant) =>
      grant.resource.type === 'composite' &&
      grant.resource.id === 'salesOrders' &&
      grant.actions.some(
        (entry) => entry.action === 'purchaseOptions' && entry.policy === undefined,
      ),
  );
}

export async function upgradeR021PurchaseFromSales(
  services: R021PurchaseFromSalesServices,
  logger: UpgradeLogger,
): Promise<R021PurchaseFromSalesReport> {
  const { authorization: authz } = services;
  const action = purchaseOptionsGrant.actions[0];
  if (
    action === undefined ||
    !authz.compositeResources.getAction('salesOrders', action.action)
  ) {
    logger.info('[r021-purchase-from-sales] declaration mismatch: unknown action; nothing written');
    return {
      targets: [...TARGETS], changed: [], unchanged: [], missing: [...TARGETS],
    };
  }
  const sets = await authz.permissionSets.list();
  const changed: string[] = [];
  const unchanged: string[] = [];
  const missing: string[] = [];
  for (const target of TARGETS) {
    const set = sets.find((entry) => entry.key === target) as StoredSet | undefined;
    if (set === undefined) {
      logger.info(`[r021-purchase-from-sales] ${target}: role missing; nothing written`);
      missing.push(target);
      continue;
    }
    const next = structuredClone(set.grants) as unknown as StoredGrant[];
    if (hasPurchaseOptions(next)) {
      logger.info(`[r021-purchase-from-sales] ${target}: already granted; nothing written`);
      unchanged.push(target);
      continue;
    }
    next.push(structuredClone(purchaseOptionsGrant) as unknown as StoredGrant);
    if (set.revision === undefined) {
      logger.info(
        `[r021-purchase-from-sales] ${target}: no revision on the stored set; refusing to overwrite; nothing written`,
      );
      throw new Error(`[r021-purchase-from-sales] ${target}: permission set has no revision; reload and rerun`);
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
          ? `[r021-purchase-from-sales] ${target}: revision changed since it was read; nothing written`
          : `[r021-purchase-from-sales] ${target}: update failed; nothing written`,
      );
      throw error;
    }
    logger.info(`[r021-purchase-from-sales] ${target}: added salesOrders.purchaseOptions`);
    changed.push(target);
  }
  logger.info(`[r021-purchase-from-sales] added: ${changed.join(',') || '(none)'}`);
  return { targets: [...TARGETS], changed, unchanged, missing };
}

export default class AuthzUpgradeR021PurchaseFromSales extends AppCommand {
  static summary = 'Give the purchase role the narrow sales-order purchase picker (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds only salesOrders.purchaseOptions to purchase: sales and every other role are deliberately left out, root is unrestricted. It creates no role, writes no user assignment, rewrites no existing grant, carries the revision it read, and writes nothing on a second run or for a missing role.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R021PurchaseFromSalesReport> {
    await this.parse(AuthzUpgradeR021PurchaseFromSales);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      return await upgradeR021PurchaseFromSales(
        {
          authorization: app.container.resolve(
            authorizationToken,
          ) as unknown as R021PurchaseFromSalesServices['authorization'],
        },
        { info: (message) => this.log(message) },
      );
    });
  }
}
