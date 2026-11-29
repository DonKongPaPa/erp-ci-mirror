import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

/**
 * R-077 P-3：已有环境跑 `pnpm nocobase authz upgrade-r077-planning-gap`。
 *
 * 只给既有的 planning 补两项：purchaseOrders.ledgerView 与 stocktakings.view。
 * 不建角色、不写用户指派，按「本条授权在不在」逐条补、不覆盖已有授权、带读到的
 * revision；重跑一个字不写，声明与已登记动作对不上时整条跳过，别的角色不动。
 */
export const TARGET = 'planning';
export const NEEDED: Readonly<Record<string, readonly string[]>> = {
  purchaseOrders: ['ledgerView'],
  stocktakings: ['view'],
};
/** 与种子逐字一致：台账窄读的数据范围用 allRecords 起步。 */
const LEDGER_SCOPES = {
  purchaseOrders: 'allRecords',
  purchaseOrderLines: 'allRecords',
  partners: 'allRecords',
  bizDictEntries: 'allRecords',
} as const;
const POLICIES: Readonly<Record<string, unknown>> = {
  purchaseOrders: { type: 'composite', scopes: LEDGER_SCOPES },
};

export interface UpgradeLogger { info(message: string): void }
export interface PlanningGapUpgradeReport {
  readonly target: string;
  readonly changed: boolean;
  readonly unchanged: boolean;
  readonly missing: boolean;
  readonly invalid: boolean;
}
export interface PlanningGapUpgradeServices {
  readonly authorization: Pick<AppAuthorization, 'permissionSets' | 'compositeResources'>;
}
interface StoredGrantAction { action: string; policy?: unknown }
interface StoredGrant { resource: { type: string; id: string }; actions: StoredGrantAction[] }
interface StoredSet { readonly revision?: string; readonly grants: CreatePermissionSetInput['grants'] }

export function neededGrants(): StoredGrant[] {
  return Object.entries(NEEDED).map(([id, actions]) => ({
    resource: { type: 'composite', id },
    actions: actions.map((action) => ({
      action,
      ...(POLICIES[id] === undefined ? {} : { policy: POLICIES[id] }),
    })),
  }));
}

function validate(authz: PlanningGapUpgradeServices['authorization']): string | undefined {
  for (const [resource, actions] of Object.entries(NEEDED)) {
    for (const action of actions) {
      if (!authz.compositeResources.getAction(resource, action)) {
        return `unknown ${resource} action ${action}`;
      }
      const problem = authz.compositeResources.validateGrant({
        resource: { type: 'composite', id: resource },
        action,
        policy: POLICIES[resource] as never,
      });
      if (problem !== undefined) return problem;
    }
  }
  return undefined;
}

function hasAll(stored: readonly StoredGrant[], candidate: StoredGrant): boolean {
  return stored.some((entry) =>
    entry.resource.type === candidate.resource.type &&
    entry.resource.id === candidate.resource.id &&
    candidate.actions.every((action) => entry.actions.some((have) =>
      have.action === action.action &&
      JSON.stringify(have.policy) === JSON.stringify(action.policy))));
}

async function updateWithRevision(
  authz: PlanningGapUpgradeServices['authorization'], target: string,
  set: StoredSet, grants: CreatePermissionSetInput['grants'], logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info(`[r077-planning-gap] ${target}: no revision; refusing to overwrite; nothing written`);
    throw new Error(`[r077-planning-gap] ${target}: permission set has no revision; reload and rerun`);
  }
  try {
    await authz.permissionSets.update(target, { key: target, grants }, set.revision);
  } catch (error) {
    logger.info(error instanceof PermissionSetConflictError
      ? `[r077-planning-gap] ${target}: revision changed since read; nothing written`
      : `[r077-planning-gap] ${target}: update failed; nothing written`);
    throw error;
  }
}

export async function upgradePlanningGap(
  services: PlanningGapUpgradeServices, logger: UpgradeLogger,
): Promise<PlanningGapUpgradeReport> {
  const problem = validate(services.authorization);
  if (problem !== undefined) {
    logger.info(`[r077-planning-gap] declaration mismatch: ${problem}; nothing written`);
    return { target: TARGET, changed: false, unchanged: false, missing: false, invalid: true };
  }
  const sets = await services.authorization.permissionSets.list();
  const set = sets.find((entry) => entry.key === TARGET);
  if (set === undefined) {
    logger.info(`[r077-planning-gap] ${TARGET}: role missing; nothing written`);
    return { target: TARGET, changed: false, unchanged: false, missing: true, invalid: false };
  }
  const stored = structuredClone(set.grants) as unknown as StoredGrant[];
  const candidates = neededGrants();
  const missing = candidates.filter((candidate) => !hasAll(stored, candidate));
  if (missing.length === 0) {
    logger.info(`[r077-planning-gap] ${TARGET}: already has all grants; nothing written`);
    return { target: TARGET, changed: false, unchanged: true, missing: false, invalid: false };
  }
  const additions = missing.map((candidate) => ({
    resource: candidate.resource,
    actions: candidate.actions.filter((action) =>
      !stored.some((entry) =>
        entry.resource.type === candidate.resource.type &&
        entry.resource.id === candidate.resource.id &&
        entry.actions.some((have) =>
          have.action === action.action &&
          JSON.stringify(have.policy) === JSON.stringify(action.policy)))),
  }));
  await updateWithRevision(
    services.authorization, TARGET, set as StoredSet,
    [...stored, ...additions] as unknown as CreatePermissionSetInput['grants'], logger,
  );
  return { target: TARGET, changed: true, unchanged: false, missing: false, invalid: false };
}

export default class AuthzUpgradeR077PlanningGap extends AppCommand {
  static summary = 'Grant planning the narrow purchase-order ledger view and stocktaking view (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds purchaseOrders.ledgerView and stocktakings.view to the existing planning role. It creates no role, writes no user assignment, rewrites no existing grant, carries the revision it read, and writes nothing on a second run or a declaration mismatch. Other roles are untouched.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<PlanningGapUpgradeReport> {
    await this.parse(AuthzUpgradeR077PlanningGap);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      return await upgradePlanningGap({
        authorization: app.container.resolve(authorizationToken) as unknown as PlanningGapUpgradeServices['authorization'],
      }, { info: (message) => this.log(message) });
    });
  }
}
