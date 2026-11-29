import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

/**
 * R-091：已有环境跑 `pnpm nocobase authz upgrade-r091-dashboard`。
 *
 * 只给七个现成岗位补 productionDashboards.view：不建角色、不写用户指派，
 * 按「本条授权在不在」逐条补、不覆盖已有授权、带读到的 revision；
 * 重跑一个字不写，声明与已登记动作对不上时整条跳过。
 * 页面入口由页面片的升级命令补 —— 本片没有页面，不猜页面 id。
 */
export const TARGETS = [
  'planning', 'production', 'warehouse', 'quality_manager',
  'quality_inspector', 'finance', 'craft',
] as const;
export const RESOURCE = 'productionDashboards';
export const ACTIONS = ['view'] as const;

export interface UpgradeLogger { info(message: string): void }
export interface DashboardUpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}
export interface DashboardUpgradeServices {
  readonly authorization: Pick<AppAuthorization, 'permissionSets' | 'compositeResources'>;
}
interface StoredGrantAction { action: string; policy?: unknown }
interface StoredGrant { resource: { type: string; id: string }; actions: StoredGrantAction[] }
interface StoredSet { readonly revision?: string; readonly grants: CreatePermissionSetInput['grants'] }

export function neededGrants(): StoredGrant[] {
  return [{
    resource: { type: 'composite', id: RESOURCE },
    actions: ACTIONS.map((action) => ({ action })),
  }];
}

function validate(authz: DashboardUpgradeServices['authorization']): string | undefined {
  for (const action of ACTIONS) {
    if (!authz.compositeResources.getAction(RESOURCE, action)) {
      return `unknown ${RESOURCE} action ${action}`;
    }
    const problem = authz.compositeResources.validateGrant({
      resource: { type: 'composite', id: RESOURCE }, action, policy: undefined,
    });
    if (problem !== undefined) return problem;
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
  authz: DashboardUpgradeServices['authorization'], target: string,
  set: StoredSet, grants: CreatePermissionSetInput['grants'], logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info(`[r091] ${target}: no revision; refusing to overwrite; nothing written`);
    throw new Error(`[r091] ${target}: permission set has no revision; reload and rerun`);
  }
  try {
    await authz.permissionSets.update(target, { key: target, grants }, set.revision);
  } catch (error) {
    logger.info(error instanceof PermissionSetConflictError
      ? `[r091] ${target}: revision changed since read; nothing written`
      : `[r091] ${target}: update failed; nothing written`);
    throw error;
  }
}

export async function upgradeDashboard(
  services: DashboardUpgradeServices, logger: UpgradeLogger,
): Promise<DashboardUpgradeReport> {
  const changed: string[] = [];
  const unchanged: string[] = [];
  const missing: string[] = [];
  const invalid: string[] = [];
  const problem = validate(services.authorization);
  if (problem !== undefined) {
    logger.info(`[r091] declaration mismatch: ${problem}; nothing written`);
    return {
      targets: [...TARGETS], changed, unchanged, missing, invalid: [...TARGETS],
    };
  }
  const candidate = neededGrants()[0] as StoredGrant;
  const sets = await services.authorization.permissionSets.list();
  for (const target of TARGETS) {
    const set = sets.find((entry) => entry.key === target);
    if (set === undefined) {
      logger.info(`[r091] ${target}: role missing; nothing written`);
      missing.push(target);
      continue;
    }
    const stored = structuredClone(set.grants) as unknown as StoredGrant[];
    if (hasAll(stored, candidate)) {
      logger.info(`[r091] ${target}: already has all grants; nothing written`);
      unchanged.push(target);
      continue;
    }
    await updateWithRevision(
      services.authorization, target, set as StoredSet,
      [...stored, candidate] as unknown as CreatePermissionSetInput['grants'], logger,
    );
    changed.push(target);
  }
  return { targets: [...TARGETS], changed, unchanged, missing, invalid };
}

export default class AuthzUpgradeR091Dashboard extends AppCommand {
  static summary = 'Grant the read-only production dashboard action to the seven business roles (existing installations).';

  static description =
    'Seed only runs on new installations. This command grants productionDashboards.view to planning, production, warehouse, quality_manager, quality_inspector, finance and craft. It creates no role, writes no user assignment, rewrites no existing grant, carries the revision it read, and writes nothing on a second run or a declaration mismatch.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<DashboardUpgradeReport> {
    await this.parse(AuthzUpgradeR091Dashboard);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      return await upgradeDashboard({
        authorization: app.container.resolve(authorizationToken) as unknown as DashboardUpgradeServices['authorization'],
      }, { info: (message) => this.log(message) });
    });
  }
}
