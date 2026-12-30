import type { AppAuthorization } from '@nocobase/app-plugin-authorization';
import { AppCommand } from '@nocobase/app-cli';
import {
  PermissionSetConflictError,
  type CreatePermissionSetInput,
} from '@nocobase/authorization/permission-sets';

import { planningBizDictShortageGrants } from '../../database/main/seeds/202612200001_seed_planning_bizdict_shortage_grants.js';

/**
 * 2026-12-20 流程体验官首轮试跑 A2-F04 / A2-F01 的升级步骤：
 * `pnpm nocobase authz upgrade-r077-planning-bizdict-shortage`。
 *
 * seed 只对新建环境生效。已有环境的 planning 缺 `bizDict.view`（首页交付提醒、
 * 订单总台账项目筛选与请购表单项目下拉都读不到）和缺料查询页的页面授权
 * （页面路由要 `page:materialShortages:access`）。本命令只给 planning 补这两条只读
 * 授权：不建角色、不写用户指派、不改已有授权、不给库存页 / 库存流水 / 价格 / 成本；
 * 别的角色一行不动。写入带读到的 revision；重跑不写、revision 不变；声明与已登记
 * 动作对不上时整条跳过。
 */
export const TARGET = 'planning';

export interface UpgradeLogger { info(message: string): void }
export interface R077PlanningBizDictShortageUpgradeReport {
  readonly targets: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
}
export interface R077PlanningBizDictShortageUpgradeServices {
  readonly authorization: Pick<AppAuthorization, 'permissionSets' | 'compositeResources'>;
}
interface StoredGrantAction {
  action: string;
  policy?: { type: string; scopes?: Record<string, unknown> };
}
interface StoredGrant { resource: { type: string; id: string }; actions: StoredGrantAction[] }
interface StoredSet {
  readonly revision?: string;
  readonly title?: CreatePermissionSetInput['title'];
  readonly grants: CreatePermissionSetInput['grants'];
}

function validate(
  authz: R077PlanningBizDictShortageUpgradeServices['authorization'],
): string | undefined {
  for (const grant of planningBizDictShortageGrants) {
    for (const action of grant.actions) {
      if (grant.resource.type === 'page') {
        if (action.action !== 'access' || action.policy !== undefined) {
          return `invalid page action ${grant.resource.id}.${action.action}`;
        }
        continue;
      }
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
  return undefined;
}

/** 已经存在的同一动作要是能展开的有效授权才算已有；带条件但展不开的不算。 */
function hasEffectiveAction(
  authz: R077PlanningBizDictShortageUpgradeServices['authorization'],
  stored: readonly StoredGrant[],
  candidate: StoredGrant,
  action: StoredGrantAction,
): boolean {
  return stored.some(
    (entry) =>
      entry.resource.type === candidate.resource.type &&
      entry.resource.id === candidate.resource.id &&
      entry.actions.some((have) => {
        if (have.action !== action.action) return false;
        if (candidate.resource.type === 'page') return have.policy === undefined;
        return (
          JSON.stringify(have.policy) === JSON.stringify(action.policy) ||
          authz.compositeResources.validateGrant({
            resource: candidate.resource,
            action: have.action,
            policy: have.policy,
          }) === undefined
        );
      }),
  );
}

async function updateWithRevision(
  authz: R077PlanningBizDictShortageUpgradeServices['authorization'],
  set: StoredSet,
  grants: CreatePermissionSetInput['grants'],
  logger: UpgradeLogger,
): Promise<void> {
  if (set.revision === undefined) {
    logger.info(
      `[r077-planning-bizdict-shortage] ${TARGET}: no revision; refusing to overwrite; nothing written`,
    );
    throw new Error(
      `[r077-planning-bizdict-shortage] ${TARGET}: permission set has no revision; reload and rerun`,
    );
  }
  try {
    await authz.permissionSets.update(
      TARGET,
      {
        key: TARGET,
        ...(set.title === undefined ? {} : { title: set.title }),
        grants,
      },
      set.revision,
    );
  } catch (error) {
    logger.info(
      error instanceof PermissionSetConflictError
        ? `[r077-planning-bizdict-shortage] ${TARGET}: revision changed since it was read; nothing written; reload and rerun`
        : `[r077-planning-bizdict-shortage] ${TARGET}: update failed; nothing written; reload and rerun`,
    );
    throw error;
  }
}

export async function upgradeR077PlanningBizDictShortage(
  services: R077PlanningBizDictShortageUpgradeServices,
  logger: UpgradeLogger,
): Promise<R077PlanningBizDictShortageUpgradeReport> {
  const { authorization: authz } = services;
  const problem = validate(authz);
  if (problem !== undefined) {
    logger.info(
      `[r077-planning-bizdict-shortage] declaration mismatch: ${problem}; nothing written`,
    );
    return {
      targets: [TARGET],
      changed: [],
      unchanged: [],
      missing: [],
      invalid: [TARGET],
    };
  }
  const sets = await authz.permissionSets.list();
  const set = sets.find((entry) => entry.key === TARGET) as StoredSet | undefined;
  if (set === undefined) {
    logger.info(`[r077-planning-bizdict-shortage] ${TARGET}: role missing; nothing written`);
    return {
      targets: [TARGET],
      changed: [],
      unchanged: [],
      missing: [TARGET],
      invalid: [],
    };
  }
  const stored = structuredClone(set.grants) as unknown as StoredGrant[];
  const candidates = structuredClone(
    planningBizDictShortageGrants,
  ) as unknown as StoredGrant[];
  const missing: StoredGrant[] = [];
  for (const candidate of candidates) {
    const absent = candidate.actions.filter(
      (action) => !hasEffectiveAction(authz, stored, candidate, action),
    );
    if (absent.length !== 0) {
      missing.push({ resource: candidate.resource, actions: absent });
    }
  }
  if (missing.length === 0) {
    logger.info(
      `[r077-planning-bizdict-shortage] ${TARGET}: already has all grants; nothing written`,
    );
    return {
      targets: [TARGET],
      changed: [],
      unchanged: [TARGET],
      missing: [],
      invalid: [],
    };
  }
  await updateWithRevision(
    authz,
    set,
    [...stored, ...missing] as unknown as CreatePermissionSetInput['grants'],
    logger,
  );
  logger.info(
    `[r077-planning-bizdict-shortage] ${TARGET}: added bizDict.view and materialShortages page access`,
  );
  return {
    targets: [TARGET],
    changed: [TARGET],
    unchanged: [],
    missing: [],
    invalid: [],
  };
}

export default class AuthzUpgradeR077PlanningBizDictShortage extends AppCommand {
  static summary =
    'Give planning the bizDict read and the material-shortages page access (existing installations).';

  static description =
    'Seed only runs on new installations. This command adds bizDict.view and the page grant "materialShortages" access to the existing planning role so the delivery reminders, order-ledger project filter, purchase-request project picker and the material-shortages page work. It grants no inventory page, no stock endpoints, no price or cost action, creates no role, writes no user assignment, rewrites no existing grant and touches no other role. Idempotent: a second run writes nothing and leaves the revision alone. Writes carry the revision that was read; a declaration mismatch writes nothing. Reload and rerun after a conflict.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<R077PlanningBizDictShortageUpgradeReport> {
    await this.parse(AuthzUpgradeR077PlanningBizDictShortage);
    return await this.withApp(async ({ app }) => {
      await app.start();
      const { authorizationToken } =
        await import('@nocobase/app-plugin-authorization/server');
      return await upgradeR077PlanningBizDictShortage(
        {
          authorization: app.container.resolve(
            authorizationToken,
          ) as unknown as R077PlanningBizDictShortageUpgradeServices['authorization'],
        },
        { info: (message) => this.log(message) },
      );
    });
  }
}
