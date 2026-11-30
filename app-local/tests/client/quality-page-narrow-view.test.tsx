import { randomUUID } from 'node:crypto';

import type { PermissionGrant } from '@nocobase/authorization/core';
import { screen } from '@testing-library/react';
import { expect, it } from 'vitest';

import QualityPage from '../../client/pages/quality/index.js';
import { renderAuthenticatedClient } from '../helpers/authenticated-client.js';

/**
 * 审计复核：部门主管的 fqc.view 按 R-003 只配工单表，消息表与初筛表读不到。
 * 页面原来把三份数据放在一个 Promise.all 里，其中一份 403 就把整页打成
 * 「读取失败」、工单也跟着变 0。这里用同样的窄授权证明：工单照常显示，
 * 读不到的两块如实说明「无权查看」，不冒充空状态、也不把错误藏掉。
 */
const T = 15_000;
const WAIT = { timeout: T };
const MESSAGES_DENIED = 'You cannot view customer messages.';
const SCREENINGS_DENIED = 'You cannot view screening details.';
const DRAFTING_DENIED = 'You cannot view drafting outcomes.';
const ROUTING_DENIED = 'You cannot view routing rules.';

const ticketOnlyGrant: PermissionGrant = {
  resource: { type: 'composite', id: 'fqc' },
  actions: [{
    action: 'view',
    policy: {
      type: 'composite',
      scopes: { fqcTickets: 'allRecords' },
    },
  }],
};

it('a viewer scoped to tickets only still sees tickets and an honest no-access note on the other cards', async () => {
  const id = randomUUID();
  const code = `FQC-${id.slice(0, 8)}`;
  await renderAuthenticatedClient(<QualityPage />, {
    locale: 'en-US',
    member: true,
    grants: [ticketOnlyGrant],
    prepare: async (server) => {
      const now = new Date();
      await server.connection.repository('fqcTickets').createOne({
        values: {
          id,
          code,
          title: 'dimension / minor',
          description: '审计复核工单',
          sourceMessageId: null,
          screeningId: null,
          category: 'dimension',
          severity: 'minor',
          ownerDepartment: null,
          assigneeId: null,
          state: 'open',
          dueAt: null,
          closedAt: null,
          createdAt: now,
          updatedAt: now,
        },
      });
    },
  });

  // 先等到工单真的显现，再断言「没有整页失败」——直接查不存在会落在加载态上。
  expect(await screen.findByText(code, {}, WAIT)).toBeVisible();
  // 整页失败的描述不该出现；卡片各自的小失败另算（统计卡照旧有自己的提示）。
  expect(screen.queryByText('You do not have permission for this action.')).not.toBeInTheDocument();
  expect(await screen.findByText(MESSAGES_DENIED, {}, WAIT)).toBeVisible();
  expect(await screen.findByText(SCREENINGS_DENIED, {}, WAIT)).toBeVisible();
  // 同一口径：代填效果与派单规则读不到也说「无权查看」，不说「读取失败」。
  expect(await screen.findByText(DRAFTING_DENIED, {}, WAIT)).toBeVisible();
  expect(await screen.findByText(ROUTING_DENIED, {}, WAIT)).toBeVisible();
  expect(screen.queryByText('Load failed')).not.toBeInTheDocument();
  expect(screen.queryByText('Could not load the routing rules.')).not.toBeInTheDocument();
}, 60_000);
