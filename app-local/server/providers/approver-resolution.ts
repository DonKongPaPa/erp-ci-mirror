import { authorizationToken, type AppAuthorization } from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import {
  databaseManagerToken,
  type DatabaseConnection,
  type DatabaseManager,
} from '@nocobase/db';
import {
  createServiceToken,
  ServiceProvider,
  type ServiceToken,
} from '@nocobase/service-provider';
import type { Knex } from 'knex';

import { activeIdsOf } from '../active-users.js';
import { createApprovalReviewerResolver } from '../lifecycles/approvals-engine.js';
import { departmentServiceToken, type DepartmentService } from './departments.js';

/**
 * R-080 一期第二片：审批人解析的共享服务。
 *
 * 请购原来把「部门主管 → 逐级向上 → root」写在自己的私有方法里，依赖它自己的
 * knex / departments / authz，别的业务片用不了。这里逐字搬过来，请购改成调用本服务，
 * 行为一字不变；更正申请按单据类型选两把尺子：
 *   - 财务类单据 → 持 `finance` 权限集的在岗用户 + root（与请款一致，没有财务主管字段）；
 *   - 其余单据 → 申请人主部门的主管，逐级向上找到第一个在岗主管，都没有回落 root。
 * root 是 unrestricted 权限集的在岗指派人；它不是员工，不经过 eligible 过滤。
 */
export class ApproverResolutionService {
  public constructor(
    private readonly database: DatabaseManager,
    private readonly departments: DepartmentService,
    private readonly authz: AppAuthorization,
  ) {}

  private connection(): DatabaseConnection {
    return this.database.connection();
  }

  private async knex(tx?: DatabaseConnection): Promise<Knex> {
    return await (tx ?? this.connection()).client<Knex>();
  }

  /** root（unrestricted 权限集的在岗指派人）；root 不是员工，不经过部门成员过滤。 */
  public async rootApprovers(): Promise<readonly string[]> {
    const sets = this.authz.permissionSets;
    const ids = new Set<string>();
    for (const set of await sets.list()) {
      if (sets.protection(set.key)?.unrestricted !== true) continue;
      for (const assignment of await sets.listAssignments(set.key)) {
        if (assignment.subject.type === 'user') ids.add(assignment.subject.id);
      }
    }
    return [...(await activeIdsOf(this.connection(), [...ids]))];
  }

  /**
   * 请购原有的部门主管链解析：先按部门编码走 R-017 的部门选择器，没有主管就逐级上报，
   * 到顶仍无人回落到 root。与请购改造前的私有方法逐字一致。
   */
  public async resolveDepartment(
    connection: DatabaseConnection,
    departmentCode: string,
    applicantId: string,
  ): Promise<readonly string[]> {
    const knex = await this.knex(connection);
    const resolver = createApprovalReviewerResolver({
      departmentByCode: async (code) => {
        const id = await this.departments.byCode(code);
        if (id === null) return null;
        const row = await knex<{ active: boolean }>('departments')
          .select('active').where('id', id).first();
        if (row?.active !== true) return null;
        return { id, managerId: await this.departments.managerOf(id) };
      },
      eligible: async (userId) => (await activeIdsOf(connection, [userId])).has(userId),
    });
    const found = await resolver(
      [{ group: 1, type: 'department', referenceId: departmentCode }],
      { scope: 'app', applicantId },
    );
    if (found.length > 0) return found;

    let departmentId = await this.departments.byCode(departmentCode);
    const seen = new Set<string>();
    while (departmentId !== null && !seen.has(departmentId)) {
      seen.add(departmentId);
      const row = await knex<{ parent_id: string | null }>('departments')
        .select('parent_id').where('id', departmentId).first();
      const parentId = row?.parent_id ?? null;
      if (parentId === null) break;
      departmentId = parentId;
      const manager = await this.departments.managerOf(parentId);
      if (manager !== null && (await activeIdsOf(connection, [manager])).has(manager)) {
        return [manager];
      }
    }
    const roots = await this.rootApprovers();
    return roots.length > 0 ? roots : [];
  }

  /** 财务类单据：持 `finance` 权限集的在岗员工 + root（与请款一致）。 */
  public async resolveFinance(): Promise<readonly string[]> {
    const sets = this.authz.permissionSets;
    const ids = new Set<string>();
    for (const assignment of await sets.listAssignments('finance')) {
      if (assignment.subject.type === 'user') ids.add(assignment.subject.id);
    }
    for (const set of await sets.list()) {
      if (sets.protection(set.key)?.unrestricted !== true) continue;
      for (const assignment of await sets.listAssignments(set.key)) {
        if (assignment.subject.type === 'user') ids.add(assignment.subject.id);
      }
    }
    return [...(await activeIdsOf(this.connection(), [...ids]))];
  }

  /** 申请人主部门的主管链；没有主部门或部门编码时直接回落 root。 */
  public async resolveApplicantDepartment(
    connection: DatabaseConnection,
    applicantId: string,
  ): Promise<readonly string[]> {
    const departmentId = await this.departments.primaryDepartmentOf(applicantId);
    if (departmentId === null) return await this.rootApprovers();
    const knex = await this.knex(connection);
    const row = await knex<{ code: string | null }>('departments')
      .select('code').where('id', departmentId).first();
    if (row?.code === null || row?.code === undefined || row.code.length === 0) {
      return await this.rootApprovers();
    }
    return await this.resolveDepartment(connection, row.code, applicantId);
  }
}

export const approverResolutionServiceToken: ServiceToken<ApproverResolutionService> =
  createServiceToken<ApproverResolutionService>('app/approver-resolution-service');

export default class ApproverResolutionProvider extends ServiceProvider<Application> {
  public readonly name = 'app.approver-resolution';

  public override register(): void {
    this.app.container.singleton(approverResolutionServiceToken, () =>
      new ApproverResolutionService(
        this.app.container.resolve(databaseManagerToken),
        this.app.container.resolve(departmentServiceToken),
        this.app.container.resolve(authorizationToken),
      ),
    );
  }
}
