import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import {
  supplierQuotationGrants,
} from '../../database/main/seeds/202612010023_seed_supplier_quotation_grants.js';

/**
 * 复刻补齐（采购与库存流水线，R-071 条目 10 / R-015）：
 * `pnpm nocobase authz upgrade-r015-supplier-quotation`。
 *
 * 已执行的 `upgrade-r015` 系列不包含这组动作。新命令只给采购角色补
 * `supplierQuotations` 的 view / create / update / void 与页面 access：销售与其余
 * 角色不动，root 天然全通；不建角色、不写用户指派、不改既有授权。
 * 幂等只看本条授权在不在；角色不存在整条跳过；写入带读到的 revision，
 * 读到之后有人改过角色就报冲突、重载重跑。
 */
export const TARGETS = ['purchase'] as const;

export interface UpgradeLogger {
  info(message: string): void;
}
export interface R015SupplierQuotationReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
}
export interface R015SupplierQuotationServices {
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

export function hasSupplierQuotationGrants(grants: readonly StoredGrant[]): boolean {
  return supplierQuotationGrants.every((wanted) =>
    grants.some(
      (grant) =>
        grant.resource.type === wanted.resource.type &&
        grant.resource.id === wanted.resource.id &&
        wanted.actions.every(
          (action) =>
            grant.actions.some(
              (entry) => entry.action === action.action && entry.policy === undefined,
            ),
        ),
    ),
  );
}

export async function upgradeR015SupplierQuotation(
  services: R015SupplierQuotationServices,
  logger: UpgradeLogger,
): Promise<R015SupplierQuotationReport> {
  const { authorization: authz } = services;
  const declarations = supplierQuotationGrants.flatMap((grant) =>
    grant.actions.map((action) => ({ resource: grant.resource, action: action.action })));
  const known = declarations.filter(
    (entry) =>
      entry.resource.type === 'page' ||
      authz.compositeResources.getAction(entry.resource.id, entry.action) !== undefined,
  );
  if (known.length !== declarations.length) {
    logger.info('[r015-supplier-quotation] declaration mismatch: unknown action; nothing written');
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
      logger.info(`[r015-supplier-quotation] ${target}: role missing; nothing written`);
      missing.push(target);
      continue;
    }
    const next = structuredClone(set.grants) as unknown as StoredGrant[];
    if (hasSupplierQuotationGrants(next)) {
      logger.info(`[r015-supplier-quotation] ${target}: already granted; nothing written`);
      unchanged.push(target);
      continue;
    }
    next.push(...(structuredClone(supplierQuotationGrants) as unknown as StoredGrant[]));
    if (set.revision === undefined) {
      logger.info(
        `[r015-supplier-quotation] ${target}: no revision on the stored set; refusing to overwrite; nothing written`,
      );
      throw new Error(`[r015-supplier-quotation] ${target}: permission set has no revision; reload and rerun`);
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
          ? `[r015-supplier-quotation] ${target}: revision changed since it was read; nothing written`
          : `[r015-supplier-quotation] ${target}: update failed; nothing written`,
      );
      throw error;
    }
    logger.info(`[r015-supplier-quotation] ${target}: added supplierQuotations grants`);
    changed.push(target);
  }
  logger.info(`[r015-supplier-quotation] added: ${changed.join(',') || '(none)'}`);
  return { targets: [...TARGETS], changed, unchanged, missing };
}

export default class AuthzUpgradeR015SupplierQuotation extends AppCommand {
  static summary = 'Give the purchase role the supplier quotation grants (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds only the supplierQuotations composite actions (view/create/update/void) and the supplierQuotations page access to purchase: sales and every other role are deliberately left out, root is unrestricted. It creates no role, writes no user assignment, rewrites no existing grant, carries the revision it read, and writes nothing on a second run or for a missing role.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R015SupplierQuotationReport> {
    await this.parse(AuthzUpgradeR015SupplierQuotation);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      return await upgradeR015SupplierQuotation(
        {
          authorization: app.container.resolve(
            authorizationToken,
          ) as unknown as R015SupplierQuotationServices['authorization'],
        },
        { info: (message) => this.log(message) },
      );
    });
  }
}
