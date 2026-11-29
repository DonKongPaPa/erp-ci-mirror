import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

/**
 * R-067 第一片「工艺文件」的升级步骤：`pnpm nocobase authz upgrade-r067-process-docs`。
 *
 * seed 只对新建环境生效；已有环境用这条命令按角色补 processDocuments 的三个动作。
 * 五个目标权限集都由更早的种子建出（craft 022、planning 003、质量两个 001、
 * production 031/R-023），命令不建角色、不补用户指派。
 *
 * 幂等只看「本条授权」（资源 + 动作 + 范围）在不在角色上；整份授权被管理员改过
 * 不影响这些动作的判断。声明对不上（资源上没有该动作 / 授权展不开）整条跳过；
 * 写入带读到的 revision，读后被改过就报错退出、重载重跑。
 */
export const RESOURCE = 'processDocuments';
export const TARGETS = [
  'craft',
  'planning',
  'quality_manager',
  'quality_inspector',
  'production',
] as const;
export const ACTIONS_BY_ROLE: Readonly<Record<string, readonly string[]>> = {
  craft: ['view', 'maintain', 'download'],
  planning: ['view', 'download'],
  quality_manager: ['view', 'download'],
  quality_inspector: ['view', 'download'],
  production: ['view', 'download'],
};

export interface UpgradeLogger {
  info(message: string): void;
}
export interface R067ProcessDocsUpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}
export interface R067ProcessDocsUpgradeServices {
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

/** 与种子 202611280039 的 processDocGrant 同一形状：一个资源一条授权。 */
export function neededGrant(role: string): StoredGrant {
  return {
    resource: { type: 'composite', id: RESOURCE },
    actions: (ACTIONS_BY_ROLE[role] ?? []).map((action) => ({ action })),
  };
}

function problemWith(
  authz: R067ProcessDocsUpgradeServices['authorization'],
  candidate: StoredGrant,
): string | undefined {
  for (const action of candidate.actions) {
    if (!authz.compositeResources.getAction(candidate.resource.id, action.action)) {
      return `unknown ${candidate.resource.id} action ${action.action}`;
    }
    const problem = authz.compositeResources.validateGrant({
      resource: candidate.resource,
      action: action.action,
      policy: action.policy,
    });
    if (problem !== undefined) return problem;
  }
  return undefined;
}

/** 只看能按当前声明展开的授权；展不开的条件不算已经补过。 */
function effectiveActions(
  authz: R067ProcessDocsUpgradeServices['authorization'],
  stored: readonly StoredGrant[],
): ReadonlySet<string> {
  const actions = new Set<string>();
  for (const grant of stored) {
    if (grant.resource.type !== 'composite' || grant.resource.id !== RESOURCE) continue;
    for (const entry of grant.actions) {
      if (
        authz.compositeResources.validateGrant({
          resource: grant.resource,
          action: entry.action,
          policy: entry.policy,
        }) === undefined
      ) {
        actions.add(entry.action);
      }
    }
  }
  return actions;
}

async function updateWithRevision(
  authz: R067ProcessDocsUpgradeServices['authorization'],
  target: string,
  set: StoredSet,
  grants: CreatePermissionSetInput['grants'],
  logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info(`[r067-documents] ${target}: no revision; refusing to overwrite; nothing written`);
    throw new Error(`[r067-documents] ${target}: permission set has no revision; reload and rerun`);
  }
  try {
    await authz.permissionSets.update(
      target,
      { key: target, ...(set.title === undefined ? {} : { title: set.title }), grants },
      set.revision,
    );
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? `[r067-documents] ${target}: revision changed since read; nothing written; reload and rerun`
        : `[r067-documents] ${target}: update failed; nothing written; reload and rerun`,
    );
    throw error;
  }
}

export async function upgradeR067ProcessDocs(
  services: R067ProcessDocsUpgradeServices,
  logger: UpgradeLogger,
): Promise<R067ProcessDocsUpgradeReport> {
  const { authorization: authz } = services;
  const changed: string[] = [];
  const unchanged: string[] = [];
  const missing: string[] = [];
  const invalid: string[] = [];
  const sets = await authz.permissionSets.list();

  // 声明先整体核对：任何一条对不上就一个角色都不写（设计「声明对不上整条跳过」）。
  const problem = TARGETS.map((target) => problemWith(authz, neededGrant(target)))
    .find((entry) => entry !== undefined);
  if (problem !== undefined) {
    for (const target of TARGETS) {
      logger.info(`[r067-documents] ${target}: declaration mismatch: ${problem}; nothing written`);
      invalid.push(target);
    }
    return { targets: [...TARGETS], changed, unchanged, missing, invalid };
  }

  for (const target of TARGETS) {
    const set = sets.find((entry) => entry.key === target);
    if (set === undefined) {
      missing.push(target);
      logger.info(`[r067-documents] ${target}: not found; skipped`);
      continue;
    }
    const stored = structuredClone(set.grants) as unknown as StoredGrant[];
    const present = effectiveActions(authz, stored);
    const missingActions = (ACTIONS_BY_ROLE[target] ?? []).filter(
      (action) => !present.has(action),
    );
    if (missingActions.length === 0) {
      unchanged.push(target);
      logger.info(`[r067-documents] ${target}: already has its process document actions; nothing written`);
      continue;
    }
    const addition: StoredGrant = {
      resource: { type: 'composite', id: RESOURCE },
      actions: missingActions.map((action) => ({ action })),
    };
    await updateWithRevision(
      authz,
      target,
      set as StoredSet,
      [...stored, addition] as unknown as CreatePermissionSetInput['grants'],
      logger,
    );
    changed.push(target);
    logger.info(`[r067-documents] ${target}: added ${missingActions.join(', ')}`);
  }
  return { targets: [...TARGETS], changed, unchanged, missing, invalid };
}

export default class AuthzUpgradeR067ProcessDocs extends AppCommand {
  static summary =
    'Grant processDocuments actions to craft, planning, quality and production (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds processDocuments.view/maintain/download to craft, and view/download to planning, quality_manager, quality_inspector and production. It never creates a role, assigns a user, rewrites an existing grant, or touches another resource. Idempotent per grant: a second run writes nothing and leaves the revision alone. Writes carry the revision that was read; reload and rerun after a conflict or a declaration mismatch.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R067ProcessDocsUpgradeReport> {
    await this.parse(AuthzUpgradeR067ProcessDocs);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      const services: R067ProcessDocsUpgradeServices = {
        authorization: app.container.resolve(authorizationToken) as unknown as R067ProcessDocsUpgradeServices['authorization'],
      };
      const report = await upgradeR067ProcessDocs(services, {
        info: (message) => this.log(message),
      });
      if (report.missing.length > 0 || report.invalid.length > 0) {
        const { CommandError } = await import('@nocobase/app-cli');
        throw new CommandError(
          `R-067: process document grants failed for missing ${report.missing.join(', ') || '(none)'} / invalid ${report.invalid.join(', ') || '(none)'}; reload and rerun.`,
          {
            code: 'R067_PROCESS_DOC_GRANTS_FAILED',
            suggestions: ['Reload and rerun pnpm nocobase authz upgrade-r067-process-docs'],
            details: { missing: report.missing, invalid: report.invalid },
          },
        );
      }
      return report;
    });
  }
}
