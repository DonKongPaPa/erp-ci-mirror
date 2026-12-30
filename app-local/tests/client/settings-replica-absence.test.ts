import {
  resolveAppClientContributions,
  type AppClientRegisteredRoute,
} from '@nocobase/app-client/plugins';
import { describe, expect, it } from 'vitest';

import { createApplicationRoutes } from '../../client/routes.js';
import { APPROVAL_WORKFLOWS } from '../../server/approvals-workflows.js';
import { BIZ_DICT_TYPES } from '../../server/providers/biz-dict.js';

/**
 * 复刻清单里「按裁决不做」的设置行（R-072 复刻补齐第三批）：
 *   RS-SET-011 其他编号/物品编号配置页（Q41：规则不可配，写死在代码里）；
 *   RS-SET-012 自定义字段引擎（R071-03：只做已用到的税率一组，引擎不做）；
 *   RS-SET-020 价格规则开关（R071-07：一客一价默认不做）；
 *   RS-SET-024 审批流设计器（R071-09：固定工作流 + 人工指定审批人）。
 *
 * 断言方式：解析真实的客户端路由贡献树，先钉住已知的页面（证明解析在工作），
 * 再断言这四类功能的路由不存在。将来谁把其中一项做出来，加路由必先红这里。
 */
const app = '@nocobase/app-template-default';

const routes = resolveAppClientContributions([
  { packageName: app, source: 'application', routes: createApplicationRoutes({}) },
]).routes;

interface RouteNode {
  readonly name: string;
  readonly path: string;
}

function flatten(
  nodes: readonly AppClientRegisteredRoute[],
  collected: RouteNode[] = [],
): RouteNode[] {
  for (const node of nodes) {
    collected.push({ name: node.name ?? '', path: node.path ?? '' });
    if (node.children) flatten(node.children, collected);
  }
  return collected;
}

const nodes = flatten(routes);
const names = nodes.map((node) => node.name);

describe('复刻裁决不做的设置功能不在路由里', () => {
  it('正向对照：解析出的树里有真实的设置页与业务字典页', () => {
    // 先证明解析在工作：树是空的时，下面的「不存在」断言全是假的。
    expect(names).toContain('settingsUsers');
    expect(names).toContain('settingsRoles');
    expect(names).toContain('bizDict');
    expect(names).toContain('approvals');
    expect(nodes.map((node) => node.path)).toContain('/settings/users');
  });

  it.each([
    ['RS-SET-011 其他编号/物品编号配置页（Q41 规则不可配）', /(numbering|code-prefix|code-config)/iu],
    ['RS-SET-012 自定义字段引擎（R071-03 只做税率一组）', /(custom-field|customField|field-definition|fieldDefinition)/iu],
    ['RS-SET-020 价格规则开关（R071-07 一客一价默认不做）', /(price-rule|priceRule|customer-price|customerPrice)/iu],
    ['RS-SET-024 审批流设计器（R071-09 固定工作流）', /(approval-designer|approvalDesigner|flow-designer|flowDesigner|approval-flow|approvalFlow)/iu],
  ])('%s：没有任何路由的名称或路径命中', (_row, marker) => {
    const hits = nodes.filter(
      (node) => marker.test(node.name) || marker.test(node.path),
    );
    expect(
      hits,
      `不该出现命中 ${String(marker)} 的路由，却命中了 ${JSON.stringify(hits)}`,
    ).toEqual([]);
  });

  it('RS-SET-024：审批仍是写死在代码里的固定工作流，没有设计器可增的工作流键', () => {
    // 模块头注释「流程定义（写代码，不做设计器）」的落地：键集合是常量，
    // 设计器要做的「用户自建流程」必须先动这张表，动了我先红。
    // stock_doc_other_out 来自 #1094（手工新建的其他出库先审批后过账）。
    expect(Object.keys(APPROVAL_WORKFLOWS).sort()).toEqual([
      'document_correction',
      'finance_request',
      'leave',
      'purchase_request',
      'simple',
      'stock_doc_other_out',
    ]);
  });

  it('RS-SET-020：字典白名单里没有价格规则一类的类型，取价不挂字典开关', () => {
    // 一客一价的预案是 itemCustomerPrices 表 + 设置开关；走字典也不会经过这张白名单。
    expect(
      BIZ_DICT_TYPES.filter((type) => /price/iu.test(type)),
    ).toEqual([]);
  });
});
