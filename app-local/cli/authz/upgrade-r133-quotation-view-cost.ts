import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import {
  quotationViewCostGrant,
  quotationViewCostRoles,
} from '../../database/main/seeds/202612220002_seed_quotation_view_cost_grants.js';

/**
 * R-133 第一片的升级步骤：`pnpm nocobase authz upgrade-r133-quotation-view-cost`。
 *
 * seed 只对新建环境生效。已有环境中只有销售这个演示角色持有 `quotations.view`
 * 与报价单页面授权（`202611280009_seed_quotation_grants` / `202611280016_seed_quotation_page_grants`），
 * 工艺、计划、财务没有报价单读权，所以只给销售补
 * `quotations.viewCost`（单件估算成本的窄动作）。本命令只补这一条授权：不建角色、
 * 不写用户指派、不改已有授权、别的角色一行不动；幂等，带 revision，声明对不上
 * 整条跳过。重跑不写、revision 不变。
 */
export const TARGETS = quotationViewCostRoles;
export const GRANT = quotationViewCostGrant;

export interface UpgradeLogger { info(message: string): void }
export interface R133QuotationViewCostUpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}
export interface R133QuotationViewCostUpgradeServices {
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

function validate(
  authz: R133QuotationViewCostUpgradeServices['authorization'],
): string | undefined {
  for (const action of GRANT.actions) {
    if (!authz.compositeResources.getAction(GRANT.resource.id, action.action)) {
      return `unknown ${GRANT.resource.id} action ${action.action}`;
    }
    const problem = authz.compositeResources.validateGrant({
      resource: GRANT.resource,
      action: action.action,
      policy: action.policy,
    });
    if (problem !== undefined) return problem;
  }
  return undefined;
}

/** 已经有同一个动作且能展开的有效授权才算已有。 */
function hasEffectiveAction(
  authz: R133QuotationViewCostUpgradeServices['authorization'],
  stored: readonly StoredGrant[],
  action: StoredGrantAction,
): boolean {
  return stored.some((entry) =>
    entry.resource.type === GRANT.resource.type &&
    entry.resource.id === GRANT.resource.id &&
    entry.actions.some((have) => {
      if (have.action !== action.action) return false;
      return (
        JSON.stringify(have.policy) === JSON.stringify(action.policy) ||
        authz.compositeResources.validateGrant({
          resource: GRANT.resource,
          action: have.action,
          policy: have.policy,
        }) === undefined
      );
    }));
}

async function updateWithRevision(
  authz: R133QuotationViewCostUpgradeServices['authorization'],
  role: string,
  set: StoredSet,
  grants: CreatePermissionSetInput['grants'],
  logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info(
      `[r133-quotation-view-cost] ${role}: no revision; refusing to overwrite; nothing written`,
    );
    throw new Error(
      `[r133-quotation-view-cost] ${role}: permission set has no revision; reload and rerun`,
    );
  }
  try {
    await authz.permissionSets.update(
      role,
      {
        key: role,
        ...(set.title === undefined ? {} : { title: set.title }),
        grants,
      },
      set.revision,
    );
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? `[r133-quotation-view-cost] ${role}: revision changed since it was read; nothing written; reload and rerun`
        : `[r133-quotation-view-cost] ${role}: update failed; nothing written; reload and rerun`,
    );
    throw error;
  }
}

export async function upgradeR133QuotationViewCost(
  services: R133QuotationViewCostUpgradeServices,
  logger: UpgradeLogger,
): Promise<R133QuotationViewCostUpgradeReport> {
  const { authorization: authz } = services;
  const problem = validate(authz);
  if (problem !== undefined) {
    logger.info(
      `[r133-quotation-view-cost] declaration mismatch: ${problem}; nothing written`,
    );
    return {
      targets: [...TARGETS],
      changed: [],
      unchanged: [],
      missing: [],
      invalid: [...TARGETS],
    };
  }
  const sets = await authz.permissionSets.list();
  const changed: string[] = [];
  const unchanged: string[] = [];
  const missing: string[] = [];
  const invalid: string[] = [];
  const candidates = structuredClone(GRANT.actions) as unknown as StoredGrantAction[];
  for (const role of TARGETS) {
    const set = sets.find((entry) => entry.key === role) as StoredSet | undefined;
    if (set === undefined) {
      logger.info(`[r133-quotation-view-cost] ${role}: role missing; nothing written`);
      missing.push(role);
      continue;
    }
    const stored = structuredClone(set.grants) as unknown as StoredGrant[];
    const absent = candidates.filter(
      (action) => !hasEffectiveAction(authz, stored, action),
    );
    if (absent.length === 0) {
      logger.info(
        `[r133-quotation-view-cost] ${role}: already has quotations.viewCost; nothing written`,
      );
      unchanged.push(role);
      continue;
    }
    const grant: StoredGrant = {
      resource: structuredClone(GRANT.resource),
      actions: structuredClone(absent),
    };
    await updateWithRevision(
      authz,
      role,
      set,
      [...stored, grant] as unknown as CreatePermissionSetInput['grants'],
      logger,
    );
    logger.info(`[r133-quotation-view-cost] ${role}: added quotations.viewCost`);
    changed.push(role);
  }
  return {
    targets: [...TARGETS],
    changed,
    unchanged,
    missing,
    invalid,
  };
}

export default class AuthzUpgradeR133QuotationViewCost extends AppCommand {
  static summary =
    'Give sales quotations.viewCost (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds exactly one action, quotations.viewCost, to the sales role only: among the four demo roles, sales is the only one that actually holds quotations.view and the quotations page grant, so craft, planning and finance are intentionally left out. It grants no BOM action and no items.viewPurchasePrice, creates no role, writes no user assignment and rewrites no existing grant. Every other role is left untouched. Idempotent: a second run writes nothing and leaves the revision alone. Writes carry the revision that was read; a declaration mismatch writes nothing. Reload and rerun after a conflict.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R133QuotationViewCostUpgradeReport> {
    await this.parse(AuthzUpgradeR133QuotationViewCost);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      return await upgradeR133QuotationViewCost(
        {
          authorization: app.container.resolve(
            authorizationToken,
          ) as unknown as R133QuotationViewCostUpgradeServices['authorization'],
        },
        { info: (message) => this.log(message) },
      );
    });
  }
}
