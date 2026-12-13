import type { PermissionGrant } from '@nocobase/authorization/core';
import {
  definePermissionSet,
  type PermissionSet,
} from '@nocobase/authorization/permission-sets';
import { defineSeed, type QueryAdapter } from '@nocobase/db';

/**
 * R019-07：标签模板的读授权。模板维护沿用 `bizDict.manage`（默认只有 root），
 * 这里只补「能打印的人」：现有持 `items.view` 的业务角色各一条
 * `labelTemplates.view`，不新增角色、不改这些角色别的授权。角色清单按本片之前
 * 已经执行的种子逐个数：销售、采购（202611240001）、仓管与车间（202611280043）、
 * 计划 / 部门经理 / 员工（202611300006；员工的 items.view 由 202611300010 撤回，
 * 这里不补）、工艺与两个质量角色（202611300007）。
 *
 * 幂等只看本条授权（资源、动作）在不在那个角色上，不比对整份授权 —— 管理员改过
 * 别的授权也照常补这条；已有的不覆盖、不重排。排在 202612130002 之后。
 */
export const LABEL_TEMPLATE_ROLES = [
  'sales',
  'purchase',
  'warehouse',
  'production',
  'planning',
  'dept_manager',
  'craft',
  'quality_manager',
  'quality_inspector',
] as const;

export const labelTemplateViewGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'labelTemplates' },
  actions: [{ action: 'view' }],
};

export const labelTemplatePermissionSets: readonly PermissionSet[] =
  LABEL_TEMPLATE_ROLES.map((role) =>
    definePermissionSet(role).grant(labelTemplateViewGrant).build(),
  );

export interface LabelTemplateGrantReport {
  readonly granted: readonly string[];
  readonly skipped: readonly string[];
}

const grantsText = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);
const parseGrants = (value: unknown): PermissionGrant[] =>
  JSON.parse(grantsText(value)) as PermissionGrant[];

function hasAction(
  stored: readonly PermissionGrant[],
  candidate: PermissionGrant,
): boolean {
  return stored.some(
    (entry) =>
      entry.resource.type === candidate.resource.type &&
      entry.resource.id === candidate.resource.id &&
      candidate.actions.every((action) =>
        entry.actions.some((have) => have.action === action.action),
      ),
  );
}

/** 只补缺的本条授权；角色不存在就跳过，不建角色。 */
export async function persistLabelTemplateGrants(
  query: QueryAdapter,
): Promise<LabelTemplateGrantReport> {
  const granted: string[] = [];
  const skipped: string[] = [];
  for (const role of LABEL_TEMPLATE_ROLES) {
    const row = await query
      .selectFrom('authorizationPermissionSets')
      .select(['key', 'grants'])
      .where('key', '=', role)
      .executeTakeFirst();
    if (!row) {
      skipped.push(role);
      continue;
    }
    const existing = parseGrants(row.grants);
    if (hasAction(existing, labelTemplateViewGrant)) {
      skipped.push(role);
      continue;
    }
    await query
      .updateTable('authorizationPermissionSets')
      .set({
        grants: JSON.stringify([...existing, labelTemplateViewGrant]),
        updatedAt: new Date(),
      })
      .where('key', '=', role)
      .execute();
    granted.push(role);
  }
  return { granted, skipped };
}

export default defineSeed({
  name: '202612130003_seed_label_template_grants',
  async run({ query }) {
    await persistLabelTemplateGrants(query);
  },
});
