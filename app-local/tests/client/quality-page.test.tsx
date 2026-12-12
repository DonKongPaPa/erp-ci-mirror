import { randomUUID } from 'node:crypto';

import type { TestApp } from '@nocobase/app-testing/server';
import type { PermissionGrant } from '@nocobase/authorization/core';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement } from 'react';
import { beforeEach, expect, it } from 'vitest';

import { APP_TIME_ZONE } from '../../client/config/app.js';
import QualityPage from '../../client/pages/quality/index.js';
import enUS from '../../client/locales/en-US.js';
import { renderAuthenticatedClient } from '../helpers/authenticated-client.js';

/**
 * R-013 验收第 6 条：质量页的按钮按权限显隐；R-003 起草稿的唯一动作是
 * 「确认并派单」（点开表单，类别/严重度/责任部门/经办人都能改，POST dispatch）。
 * R-002 验收第 17 条：初筛明细每行带出处（规则/模型、回落原因、知识引用），
 * 派单之后草稿原样、下方追加确认记录；页面上多一张「代填效果」卡片。
 *
 * 用真实的应用与授权：测试用户是自助注册的普通成员，另按本文件给的授权建一份权限集，
 * `useCan` 走真实的 `GET authorization/permissions`，端点也真的按授权判定。所以这里
 * 断言的是「按钮显隐」与「请求真的发出去」，不是被 mock 掉的行为。
 */

const ALL_FQC_SCOPES = {
  fqcMessages: 'allRecords',
  fqcScreenings: 'allRecords',
  fqcTickets: 'allRecords',
  // R-002：确认要读写确认记录表；没配范围就是拒绝。
  fqcScreeningReviews: 'allRecords',
  // R-003：派单时服务端按调用者的范围读派单规则；质量角色照 seed 配这张表。
  fqcRoutingRules: 'allRecords',
} as const;

/** R-003 S2：投递只写消息与初筛两张表，工单表的范围已收掉。 */
const INTAKE_FQC_SCOPES = {
  fqcMessages: 'allRecords',
  fqcScreenings: 'allRecords',
} as const;

/** 一个业务动作的授权；数据范围照 seed，全部填「全部」。 */
const fqcGrant = (...actions: string[]): PermissionGrant => ({
  resource: { type: 'composite', id: 'fqc' },
  actions: actions.map((action) => ({
    action,
    policy: {
      type: 'composite',
      scopes: action === 'intake' ? INTAKE_FQC_SCOPES : ALL_FQC_SCOPES,
    },
  })),
});

interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly search: string;
  readonly headers: Headers;
  readonly body: string;
}

/** 记录页面向真实服务端发出的请求，断言头、请求体与取数次数。 */
function recordRequests() {
  const requests: Recorded[] = [];
  return {
    requests,
    beforeRequest: async (request: Request) => {
      requests.push({
        method: request.method,
        path: new URL(request.url).pathname,
        search: new URL(request.url).search,
        headers: new Headers(request.headers),
        body: await request.clone().text(),
      });
    },
  };
}

const paths = (requests: readonly Recorded[], path: string, method: string) =>
  requests.filter(
    (request) => request.path.endsWith(path) && request.method === method,
  );

/** 等权限快照读完：等待期 `can` 是 false，不等就把「没有按钮」当成没有权限。 */
const waitForPermissions = (requests: readonly Recorded[]) =>
  waitFor(() => {
    if (!paths(requests, '/api/authorization/permissions', 'GET').length) {
      throw new Error('权限快照还没读回来');
    }
  });

/** 插一条初筛。列表端点按行的状态算 canReview，这里只造数据。 */
async function insertScreening(
  server: TestApp,
  outcome: string,
  summary: string,
  /** R-002 的出处列；不传就走迁移的默认值（规则版、没跑过模型、无引用）。 */
  provenance: {
    readonly engine?: string;
    readonly promptVersion?: string | null;
    readonly degraded?: boolean;
    readonly degradeReason?: string | null;
    readonly knowledgeRefs?: string[] | null;
    readonly redacted?: boolean;
    readonly confidence?: string;
    readonly modelName?: string;
  } = {},
): Promise<string> {
  const id = randomUUID();
  const now = new Date();
  await server.connection.repository('fqcScreenings').createOne({
    values: {
      id,
      messageId: randomUUID(),
      category: 'dimension',
      severity: 'minor',
      suggestedOwner: null,
      summary,
      confidence: '0.3500',
      modelName: 'r013-client-test',
      outcome,
      createdAt: now,
      updatedAt: now,
      ...provenance,
    },
  });
  return id;
}

/** 插一行确认记录，用来给「代填效果」的对照数字造数据。 */
async function insertReview(
  server: TestApp,
  screeningId: string,
  category: string,
  severity: string,
): Promise<string> {
  const id = randomUUID();
  await server.connection.repository('fqcScreeningReviews').createOne({
    values: {
      id,
      screeningId,
      kind: 'confirm',
      category,
      severity,
      departmentId: null,
      actorId: 'stats-fixture-actor',
      createdAt: new Date(),
    },
  });
  return id;
}

/** 在统计卡里找一行「标签 + 数字」，断言数字与给定的值一致。 */
function expectStat(
  card: HTMLElement,
  label: string,
  value: number,
): void {
  const row = within(card).getByText(label).closest('div');
  expect(row, `统计卡里要有「${label}」这一行`).not.toBeNull();
  expect(
    within(row as HTMLElement).getByText(String(value)),
    `「${label}」应显示 ${value}`,
  ).toBeVisible();
}

/** 插一条工单，用来钉列表里的时间格式；带 screeningId 时草稿视为已派单。 */
async function insertTicket(
  server: TestApp,
  createdAt: string,
  overrides: { readonly screeningId?: string } = {},
): Promise<string> {
  const id = randomUUID();
  await server.connection.repository('fqcTickets').createOne({
    values: {
      id,
      code: `FQC-${id.slice(0, 8)}`,
      title: 'dimension / minor',
      description: '时间格式测试工单',
      sourceMessageId: null,
      screeningId: overrides.screeningId ?? null,
      category: 'dimension',
      severity: 'minor',
      ownerDepartment: null,
      assigneeId: null,
      state: 'open',
      dueAt: null,
      closedAt: null,
      createdAt,
      updatedAt: createdAt,
    },
  });
  return id;
}

/** 派单目标部门的固定 id：派单的服务端校验要求这个部门存在且未停用。 */
const DISPATCH_DEPARTMENT_ID = 'dept-dispatch-rule';

/** 插派单目标部门。 */
async function insertDispatchDepartment(server: TestApp): Promise<string> {
  const id = DISPATCH_DEPARTMENT_ID;
  const now = new Date();
  await server.connection.repository('departments').createOne({
    values: {
      id,
      title: 'Assembly workshop',
      createdAt: now,
      updatedAt: now,
    },
  });
  return id;
}

/** 尺寸类的派单规则指向派单部门：派单不带 departmentId 时按它取。 */
async function insertDimensionRoutingRule(server: TestApp): Promise<void> {
  await server.connection.repository('fqcRoutingRules').createOne({
    values: {
      category: 'dimension',
      departmentId: DISPATCH_DEPARTMENT_ID,
      updatedAt: new Date(),
      updatedBy: 'routing-rule-fixture',
    },
  });
}

/** 插一条客户消息，用来钉频道的显示名。 */
async function insertMessage(
  server: TestApp,
  channel: string,
  receivedAt: string,
): Promise<string> {
  const id = randomUUID();
  await server.connection.repository('fqcMessages').createOne({
    values: {
      id,
      channel,
      externalId: null,
      senderName: 'Test customer',
      senderContact: null,
      content: '频道显示名测试消息',
      rawContentType: 'text',
      receivedAt,
      // R-026：反馈单的状态只有 open 与 discarded；样例数据跟设计走。
      status: 'open',
      createdAt: receivedAt,
      updatedAt: receivedAt,
    },
  });
  return id;
}

beforeEach(() => window.sessionStorage.clear());

it('shows the new-feedback entry to a seeded staff member', async () => {
  const { beforeRequest, requests } = recordRequests();
  await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view')],
    beforeRequest,
  });
  await screen.findByText(enUS.quality.tickets.empty);
  await waitForPermissions(requests);
  const link = await within(screen.getByTestId('feedback-entry')).findByRole(
    'button',
    { name: enUS.quality.newFeedback },
  );
  expect(link.getAttribute('href')).toMatch(/\/feedbacks\/new$/);
  expect(paths(requests, '/api/quality/intake', 'POST')).toHaveLength(0);
});

it('shows the new-feedback entry to a user with fqc.submit and never posts the demo intake', async () => {
  const { beforeRequest, requests } = recordRequests();
  await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view', 'submit')],
    beforeRequest,
  });
  const entry = await screen.findByTestId('feedback-entry');
  const link = await within(entry).findByRole('button', {
    name: enUS.quality.newFeedback,
  });
  expect(link.getAttribute('href')).toMatch(/\/feedbacks\/new$/);
  expect(
    screen.queryByPlaceholderText(enUS.quality.intake.contentPlaceholder),
  ).not.toBeInTheDocument();
  expect(paths(requests, '/api/quality/intake', 'POST')).toHaveLength(0);
});

it('dispatches a needs-review row via confirm-and-dispatch and refetches the list', async () => {
  const user = userEvent.setup();
  const { beforeRequest, requests } = recordRequests();
  let screeningId = '';
  await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view', 'handle')],
    beforeRequest,
    prepare: async (server) => {
      // 派单的服务端取值：责任部门按这一类的派单规则，所以先插部门与规则。
      await insertDispatchDepartment(server);
      await insertDimensionRoutingRule(server);
      screeningId = await insertScreening(
        server,
        'needs-review',
        'A human has to look at this one',
      );
    },
  });

  const dispatchButton = await screen.findByTestId('dispatch-button');
  expect(
    await screen.findByText('A human has to look at this one'),
  ).toBeVisible();
  const readsBefore = paths(requests, '/api/quality/screenings', 'GET').length;

  await user.click(dispatchButton);
  const dialog = await screen.findByRole('dialog');
  await user.click(
    within(dialog).getByRole('button', { name: enUS.quality.dispatch.submit }),
  );
  const dispatchPath = `/api/quality/screenings/${screeningId}/dispatch`;
  await waitFor(() =>
    expect(paths(requests, dispatchPath, 'POST')).toHaveLength(1),
  );
  const dispatch = paths(requests, dispatchPath, 'POST')[0];
  // 表单预填了草稿的类别与严重度；责任部门留空 = 按派单规则（请求里没有这个键）。
  expect(JSON.parse(dispatch!.body)).toEqual({
    category: 'dimension',
    severity: 'minor',
  });

  await waitFor(() =>
    expect(
      paths(requests, '/api/quality/screenings', 'GET').length,
    ).toBeGreaterThan(readsBefore),
  );
  // 派单之后这份草稿有工单了，重新取到的列表里派单按钮消失。
  await waitFor(() =>
    expect(screen.queryByTestId('dispatch-button')).not.toBeInTheDocument(),
  );
});

it('shows no dispatch button for a draft that already has a ticket', async () => {
  const { beforeRequest, requests } = recordRequests();
  await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view', 'handle')],
    beforeRequest,
    prepare: async (server) => {
      const screeningId = await insertScreening(
        server,
        'reviewed',
        'Already dispatched draft',
      );
      await insertTicket(server, '2026-11-24T11:20:00.000Z', { screeningId });
    },
  });
  expect(await screen.findByText('Already dispatched draft')).toBeVisible();
  await waitForPermissions(requests);
  expect(screen.queryByTestId('dispatch-button')).not.toBeInTheDocument();
});

it('shows no dispatch button to a user without fqc.handle', async () => {
  const { beforeRequest, requests } = recordRequests();
  await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view')],
    beforeRequest,
    prepare: async (server) => {
      await insertScreening(
        server,
        'needs-review',
        'Awaiting a reviewer who cannot act',
      );
    },
  });
  expect(
    await screen.findByText('Awaiting a reviewer who cannot act'),
  ).toBeVisible();
  await waitForPermissions(requests);
  expect(screen.queryByTestId('dispatch-button')).not.toBeInTheDocument();
});

it('intake permission alone does not bring back the demo intake form', async () => {
  const { beforeRequest, requests } = recordRequests();
  await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view', 'intake')],
    beforeRequest,
  });
  await screen.findByText(enUS.quality.tickets.empty);
  await waitForPermissions(requests);
  const link = await within(screen.getByTestId('feedback-entry')).findByRole(
    'button',
    { name: enUS.quality.newFeedback },
  );
  expect(link.getAttribute('href')).toMatch(/\/feedbacks\/new$/);
  expect(
    screen.queryByPlaceholderText(enUS.quality.intake.contentPlaceholder),
  ).not.toBeInTheDocument();
  expect(paths(requests, '/api/quality/intake', 'POST')).toHaveLength(0);
});

it('leaves no unknown-intake notice behind after leaving and returning to the page', async () => {
  function PageWithToggle(): ReactElement {
    const [shown, setShown] = useState(true);
    return (
      <>
        <button onClick={() => setShown((value) => !value)}>
          {shown ? 'Leave page' : 'Return to page'}
        </button>
        {shown ? <QualityPage /> : null}
      </>
    );
  }
  const { beforeRequest, requests } = recordRequests();
  await renderAuthenticatedClient(<PageWithToggle />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view', 'intake', 'submit')],
    beforeRequest,
  });
  expect(
    await screen.findByRole('button', { name: enUS.quality.newFeedback }),
  ).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Leave page' }));
  await userEvent.click(screen.getByRole('button', { name: 'Return to page' }));
  expect(
    await screen.findByRole('button', { name: enUS.quality.newFeedback }),
  ).toBeVisible();
  expect(
    screen.queryByText(enUS.quality.intake.outcomeUnknown),
  ).not.toBeInTheDocument();
  expect(paths(requests, '/api/quality/intake', 'POST')).toHaveLength(0);
});

it('keeps the feedback entry slot stable while permissions load', async () => {
  let releasePermissions: () => void = () => {};
  const permissionsGate = new Promise<void>((resolve) => {
    releasePermissions = resolve;
  });
  const { beforeRequest, requests } = recordRequests();
  await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view', 'handle', 'submit')],
    beforeRequest: async (request) => {
      if (
        new URL(request.url).pathname.endsWith('/api/authorization/permissions')
      ) {
        await permissionsGate;
      }
      await beforeRequest(request);
    },
    prepare: async (server) => {
      await insertScreening(
        server,
        'needs-review',
        'Permission placeholder row',
      );
    },
  });

  await screen.findByText('Permission placeholder row');
  const entry = screen.getByTestId('feedback-entry');
  expect(entry, '槽位从等待期就在，权限落定不新建节点').toHaveClass('min-h-11');
  expect(
    within(entry).queryByRole('button', { name: enUS.quality.newFeedback }),
  ).not.toBeInTheDocument();
  expect(
    document.querySelector('[data-slot="review-placeholder"]'),
  ).not.toBeNull();

  await act(async () => releasePermissions());

  const link = await within(entry).findByRole('button', {
    name: enUS.quality.newFeedback,
  });
  expect(screen.getByTestId('feedback-entry'), '槽位节点前后同一个').toBe(entry);
  expect(link.getAttribute('href')).toMatch(/\/feedbacks\/new$/);
  const column = entry.parentElement as HTMLElement;
  const columnTitles = [...column.children].map(
    (child) => child.querySelector('[data-slot="card-title"]')?.textContent,
  );
  expect(columnTitles).toContain(enUS.quality.department.title);
  expect(columnTitles).toContain(enUS.quality.drafting.title);
  expect(
    columnTitles.indexOf(enUS.quality.department.title),
  ).toBeLessThan(columnTitles.indexOf(enUS.quality.drafting.title));
  expect(document.querySelector('[data-slot="review-placeholder"]')).toBeNull();
  expect(await screen.findByTestId('dispatch-button')).toBeVisible();
  await waitForPermissions(requests);
});

it('renders the drafting outcomes skeleton rows with the real labels so the line boxes match', async () => {
  let releaseStats: () => void = () => {};
  const statsGate = new Promise<void>((resolve) => {
    releaseStats = resolve;
  });
  const { beforeRequest } = recordRequests();
  await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view')],
    beforeRequest: async (request) => {
      if (
        new URL(request.url).pathname.endsWith('/api/quality/drafting/stats')
      ) {
        await statsGate;
      }
      await beforeRequest(request);
    },
    prepare: async (server) => {
      await insertScreening(server, 'auto', 'A rule draft behind the skeleton');
    },
  });

  // 骨架态：14 行都是真实标签 + 不撑高行盒的骨架块（`h-3` 小于文本行盒）。
  // 行里有了真实文本，行盒与加载完成后的数字行完全一致 —— 固定高度的块猜
  // 行高猜不准（`h-5` 在运行态解析成 18px，行盒 19.19px，重量报告量过）。
  const expectedLabels = [
    enUS.quality.drafting.total,
    enUS.quality.drafting.rules,
    enUS.quality.drafting.model,
    enUS.quality.drafting.confirmed,
    enUS.quality.drafting.categoryMatched,
    enUS.quality.drafting.categoryMismatched,
    enUS.quality.drafting.severityMatched,
    enUS.quality.drafting.severityMismatched,
    enUS.quality.drafting.redacted,
    enUS.quality.screenings.degrade['model-disabled'],
    enUS.quality.screenings.degrade['model-not-configured'],
    enUS.quality.screenings.degrade['model-error'],
    enUS.quality.screenings.degrade.timeout,
    enUS.quality.screenings.degrade['invalid-output'],
  ];
  const card = await screen.findByTestId('drafting-stats');
  const skeletonRows = card.querySelectorAll('div[aria-hidden="true"]');
  expect(skeletonRows, '骨架行要铺满 14 行').toHaveLength(14);
  const rowTexts = [...skeletonRows].map((row) => row.textContent ?? '');
  for (const text of rowTexts) {
    expect(text.length, '每个骨架行都要含文本节点（真实标签）').toBeGreaterThan(
      0,
    );
  }
  expect(
    [...rowTexts].sort(),
    '骨架行要渲染全部 14 个行标签',
  ).toEqual([...expectedLabels].sort());
  const skeletonClassName = skeletonRows[0]!.className;
  expect(skeletonClassName).toBe('flex items-center justify-between text-sm');
  expect(
    skeletonRows[0]!.querySelector('[data-slot="skeleton"]'),
    '数字位的骨架块不许撑高行盒',
  ).toHaveClass('h-3');

  await act(async () => releaseStats());

  // 骨架行与数字行渲染的是同一组静态标签，`findByText` 会立刻命中骨架里的标签，
  // 并不表示统计已经回来（远端慢，断言时骨架还在：expected 0 but got 14）。
  // 先等到 14 行数字行真的换掉骨架行，再同步取第一行。
  await waitFor(
    () => {
      expect(
        card.querySelectorAll(
          'div.flex.items-center.justify-between.text-sm:not([aria-hidden="true"])',
        ),
        '统计到达后要渲染 14 行数字行',
      ).toHaveLength(14);
    },
    { timeout: 15_000 },
  );
  const firstLabel = within(card).getByText(enUS.quality.drafting.total);
  const dataRow = firstLabel.closest('div') as HTMLElement;
  expect(
    dataRow.className,
    '数字行的行类要和骨架行一字不差：行盒相同，高度差才是 0',
  ).toBe(skeletonClassName);
  expect(card.querySelectorAll('div[aria-hidden="true"]')).toHaveLength(0);
});

it('shows a prompt in the feedback entry slot and at the review button when permissions fail to load', async () => {
  await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view', 'handle', 'submit')],
    beforeRequest: async (request) => {
      if (
        new URL(request.url).pathname.endsWith('/api/authorization/permissions')
      ) {
        throw new Error('permissions unavailable');
      }
    },
    prepare: async (server) => {
      await insertScreening(
        server,
        'needs-review',
        'Permission read failed row',
      );
    },
  });

  const entry = await screen.findByTestId('feedback-entry');
  expect(
    await within(entry).findByRole('alert'),
    '读取失败时新建反馈入口的位置要有提示',
  ).toHaveTextContent(enUS.quality.permissionFailed);
  expect(
    within(entry).queryByRole('button', { name: enUS.quality.newFeedback }),
  ).not.toBeInTheDocument();

  expect(await screen.findByText('Permission read failed row')).toBeVisible();
  expect(
    await screen.findByTestId('review-permission-error'),
  ).toHaveTextContent(enUS.quality.permissionFailed);
  expect(screen.queryByTestId('dispatch-button')).not.toBeInTheDocument();
});

it('keeps the feedback entry regardless of the handle permission', async () => {
  const { beforeRequest, requests } = recordRequests();
  await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view', 'handle')],
    beforeRequest,
    prepare: async (server) => {
      await insertScreening(server, 'needs-review', 'No permission row');
    },
  });
  await waitForPermissions(requests);
  expect(await screen.findByText('No permission row')).toBeVisible();

  await waitFor(() => {
    const entry = screen.getByTestId('feedback-entry');
    expect(
      within(entry).getByRole('button', { name: enUS.quality.newFeedback }),
    ).toBeVisible();
    expect(within(entry).queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByTestId('dispatch-button')).toBeVisible();
  });
});

it('fills the ticket area with skeleton rows while the first load runs', async () => {
  let releaseTickets: () => void = () => {};
  const ticketGate = new Promise<void>((resolve) => {
    releaseTickets = resolve;
  });
  const { beforeRequest } = recordRequests();
  await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view')],
    beforeRequest: async (request) => {
      if (new URL(request.url).pathname.endsWith('/api/quality/tickets')) {
        await ticketGate;
      }
      await beforeRequest(request);
    },
  });

  const loading = await screen.findByTestId('ticket-loading');
  expect(loading).toHaveClass('min-h-96');
  expect(
    loading.querySelectorAll('[data-testid="ticket-loading-row"]'),
    '加载占位要铺出与真实列表同量级的骨架行',
  ).toHaveLength(8);

  await act(async () => releaseTickets());
  expect(await screen.findByText(enUS.quality.tickets.empty)).toBeVisible();
  expect(screen.queryByTestId('ticket-loading')).not.toBeInTheDocument();
});

it.each([
  ['en-US', 'en-US'],
  ['zh-CN', 'zh-CN'],
])('formats ticket times in the interface locale (%s)', async (locale) => {
  const createdAt = '2026-11-24T11:20:00.000Z';
  await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale,
    member: true,
    grants: [fqcGrant('view')],
    prepare: async (server) => {
      await insertTicket(server, createdAt);
    },
  });
  // 实现走全站固定时区的 dateText（带年份）；期望用同一组选项与同一时区算，
  // 不跟运行机器的本地时区走，也不写死某个时区的文本。
  const expected = new Intl.DateTimeFormat(locale, {
    timeZone: APP_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(createdAt));
  expect(await screen.findByText(expected)).toBeVisible();
});

it('shows a known message channel by its localized name', async () => {
  const receivedAt = '2026-11-24T11:20:00.000Z';
  await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view')],
    prepare: async (server) => {
      await insertMessage(server, 'wechat', receivedAt);
    },
  });
  expect(await screen.findByText('WeChat')).toBeVisible();
  expect(screen.queryByText('wechat')).not.toBeInTheDocument();
});

it('does not point users at a demo intake form they may not see', async () => {
  const { beforeRequest, requests } = recordRequests();
  await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view')],
    beforeRequest,
  });
  expect(await screen.findByText(enUS.quality.tickets.empty)).toBeVisible();
  expect(enUS.quality.tickets.empty).not.toMatch(/form|submit/iu);
  expect(
    screen.queryByPlaceholderText(enUS.quality.intake.contentPlaceholder),
  ).not.toBeInTheDocument();
  expect(paths(requests, '/api/quality/intake', 'POST')).toHaveLength(0);
});

it('marks each screening row with its engine and the model reason (R-002 17)', async () => {
  await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view')],
    prepare: async (server) => {
      // 三种出处各一条：开关关着的规则版（默认场景）、模型版、回落过的规则版。
      await insertScreening(server, 'needs-review', 'Rules only, switch off', {
        degradeReason: 'model-disabled',
      });
      await insertScreening(server, 'auto', 'Model draft', {
        engine: 'model',
        modelName: 'mock/model-x',
        promptVersion: 'fqc-draft-1',
        confidence: '0.9000',
        redacted: true,
      });
      await insertScreening(server, 'auto', 'Fell back draft', {
        degraded: true,
        degradeReason: 'invalid-output',
        redacted: true,
      });
    },
  });
  expect(await screen.findByText('Rules only, switch off')).toBeVisible();
  // 开关关着的规则版：规则徽章 + 「没跑模型」的原因，不空白也不报错。
  const switchOffRow = screen
    .getByText('Rules only, switch off')
    .closest('li') as HTMLElement;
  expect(
    within(switchOffRow).getByText(enUS.quality.screenings.engines.rules),
  ).toBeVisible();
  expect(
    within(switchOffRow).getByText(
      enUS.quality.screenings.degrade['model-disabled'],
    ),
  ).toBeVisible();
  // 回落过的规则版：回落标记带着原因。
  const fellBackRow = screen
    .getByText('Fell back draft')
    .closest('li') as HTMLElement;
  expect(
    within(fellBackRow).getByText(enUS.quality.screenings.engines.rules),
  ).toBeVisible();
  expect(
    within(fellBackRow).getByText(
      enUS.quality.screenings.degraded.replace(
        '{{reason}}',
        enUS.quality.screenings.degrade['invalid-output'],
      ),
    ),
  ).toBeVisible();
  // 模型版：模型徽章，五个回落原因一个都没有。
  const modelRow = screen
    .getByText('Model draft')
    .closest('li') as HTMLElement;
  expect(
    within(modelRow).getByText(enUS.quality.screenings.engines.model),
  ).toBeVisible();
  for (const reason of Object.values(enUS.quality.screenings.degrade)) {
    expect(within(modelRow).queryByText(reason)).toBeNull();
  }
  expect(within(modelRow).queryByText(enUS.quality.screenings.degraded)).toBeNull();
});

it('shows knowledge references as identifiers and similar cases only as a count (R-002 17)', async () => {
  await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view')],
    prepare: async (server) => {
      await insertScreening(server, 'auto', 'Referenced draft', {
        knowledgeRefs: ['kb:standards-doc#4', 'case:scr-aabbcc', 'case:scr-ddeeff'],
      });
      await insertScreening(server, 'auto', 'Unreferenced draft');
    },
  });
  expect(await screen.findByText('Referenced draft')).toBeVisible();
  // 知识库引用显示标识（客户端解析不出标题）。
  expect(screen.getByText('Quality standards: standards-doc#4')).toBeVisible();
  // 相似案例只显示条数。
  expect(screen.getByText('Similar cases referenced: 2')).toBeVisible();
  // case: 的标识不出现在页面上，更不是能点开的链接。
  expect(screen.queryByText('scr-aabbcc')).not.toBeInTheDocument();
  expect(screen.queryByText('scr-ddeeff')).not.toBeInTheDocument();
  const referencedRow = screen
    .getByText('Referenced draft')
    .closest('li') as HTMLElement;
  expect(within(referencedRow).queryByRole('link')).not.toBeInTheDocument();
  // 没有引用的行不渲染出处行。
  const unreferencedRow = screen
    .getByText('Unreferenced draft')
    .closest('li') as HTMLElement;
  expect(
    within(unreferencedRow).queryByText(/Similar cases referenced/),
  ).toBeNull();
  expect(
    within(unreferencedRow).queryByText(/Quality standards/),
  ).toBeNull();
});

it('keeps the draft untouched and records who confirmed what when (R-002 9, 17)', async () => {
  const user = userEvent.setup();
  const { beforeRequest, requests } = recordRequests();
  let actorName = '';
  let actorId = '';
  await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view', 'handle')],
    beforeRequest,
    prepare: async (server, session) => {
      actorName = session.user.name;
      actorId = session.user.id;
      // 派单的服务端取值：责任部门按这一类的派单规则。
      await insertDispatchDepartment(server);
      await insertDimensionRoutingRule(server);
      await insertScreening(server, 'needs-review', 'Draft that stays as it is', {
        degradeReason: 'model-disabled',
      });
    },
  });
  const summary = await screen.findByText('Draft that stays as it is');
  const dispatchButton = await screen.findByTestId('dispatch-button');
  const rowBefore = summary.closest('li') as HTMLElement;
  expect(
    within(rowBefore).getByText(enUS.quality.screenings.engines.rules),
  ).toBeVisible();
  // 派单之前这一行没有确认记录：「谁在何时确认成什么」只在派单之后多出来。
  expect(
    within(rowBefore).queryByTestId('review-record'),
    '派单之前不能已经显示确认记录',
  ).toBeNull();

  await user.click(dispatchButton);
  const dialog = await screen.findByRole('dialog');
  await user.click(
    within(dialog).getByRole('button', { name: enUS.quality.dispatch.submit }),
  );
  await waitFor(() =>
    expect(
      paths(requests, '/api/quality/screenings', 'GET').length,
    ).toBeGreaterThan(0),
  );
  // 重取列表之后按钮消失（这一行已经有工单）。
  await waitFor(() =>
    expect(screen.queryByTestId('dispatch-button')).not.toBeInTheDocument(),
  );
  // 草稿原样不动：摘要、类别、严重度与引擎徽章都还是派单前的值。
  expect(screen.getByText('Draft that stays as it is')).toBeVisible();
  const rowAfter = screen
    .getByText('Draft that stays as it is')
    .closest('li') as HTMLElement;
  expect(
    within(rowAfter).getByText(enUS.quality.screenings.engines.rules),
  ).toBeVisible();
  expect(within(rowAfter).getByText('Dimension')).toBeVisible();
  expect(within(rowAfter).getByText('Minor')).toBeVisible();
  // 下方追加「谁在何时确认成什么」：确认人、时间、确认成的类别与严重度。
  const record = within(rowAfter).getByTestId('review-record');
  expect(record, '确认行要带着确认人姓名').toHaveTextContent(actorName);
  expect(record, '页面上不再把账号 id 显示给用户').not.toHaveTextContent(
    actorId,
  );
  expect(record).toHaveTextContent('Dimension');
  expect(record).toHaveTextContent('Minor');
  expect(record).toHaveTextContent(
    /\d{2}:\d{2}/u,
    '确认行要带着时间',
  );
});

it('shows who dispatched only after the list refetch, never as a guess (R-002 17)', async () => {
  const user = userEvent.setup();
  const summary = 'Name is present once the list brings it back';
  let dispatchSent = false;
  let releaseList: () => void = () => {};
  const listGate = new Promise<void>((resolve) => {
    releaseList = resolve;
  });
  const { beforeRequest } = recordRequests();
  const view = await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view', 'handle')],
    beforeRequest: async (request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith('/dispatch') && request.method === 'POST') {
        dispatchSent = true;
      }
      // 派单之后的初筛列表重取先扣住：这段时间里页面不能编出一条确认记录。
      if (
        dispatchSent &&
        path.endsWith('/api/quality/screenings') &&
        request.method === 'GET'
      ) {
        await listGate;
      }
      await beforeRequest(request);
    },
    prepare: async (server) => {
      await insertDispatchDepartment(server);
      await insertDimensionRoutingRule(server);
      await insertScreening(server, 'needs-review', summary);
    },
  });
  try {
    await user.click(await screen.findByTestId('dispatch-button'));
    await user.click(
      await screen.findByRole('button', { name: enUS.quality.dispatch.submit }),
    );
    await waitFor(() => expect(dispatchSent).toBe(true));
    // 对话框关闭说明派单成功、成功处理已经跑完；这时列表重取还被扣着，
    // 页面上不能已经有一条确认记录 —— 它只能来自重取的列表响应。
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(screen.queryByTestId('review-record')).toBeNull();

    await act(async () => releaseList());
    const row = await screen
      .findByText(summary)
      .then((text) => text.closest('li') as HTMLElement);
    const record = await within(row).findByTestId(
      'review-record',
      {},
      { timeout: 15_000 },
    );
    expect(record, '重取回来的记录要带着确认人姓名').toHaveTextContent(
      'Test member',
    );
    expect(record, '确认记录不能出现空姓名').not.toHaveTextContent(
      /Confirmed by\s+·/u,
    );
  } finally {
    releaseList();
    view.unmount();
  }
}, 60_000);

it('shows the review record from the list response after remounting (R-002 17)', async () => {
  const user = userEvent.setup();
  const summary = 'Confirmed before the page was remounted';
  const first = await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view', 'handle')],
    prepare: async (server) => {
      await insertDispatchDepartment(server);
      await insertDimensionRoutingRule(server);
      await insertScreening(server, 'needs-review', summary);
    },
  });
  const actorId = first.session.user.id;
  try {
    await user.click(await screen.findByTestId('dispatch-button'));
    const dialog = await screen.findByRole('dialog');
    await user.click(
      within(dialog).getByRole('button', { name: enUS.quality.dispatch.submit }),
    );
    // 先等到第一次挂载里确认记录真的出现，再进行刷新：否则可能还没写完就卸载。
    await waitFor(
      () => {
        const row = screen.getByText(summary).closest('li') as HTMLElement;
        expect(within(row).getByTestId('review-record')).toBeVisible();
      },
      { timeout: 15_000 },
    );
  } finally {
    first.unmount();
  }

  // 全新的一次挂载：本会话的记忆是空的，页面上的确认记录只能来自列表响应。
  let listReview: { actorName?: string } | undefined;
  const second = await renderAuthenticatedClient(
    <QualityPage />,
    {
      route: '/quality',
      locale: 'en-US',
      member: true,
      grants: [fqcGrant('view', 'handle')],
      afterResponse: async (request, response) => {
        if (
          new URL(request.url).pathname.endsWith('/api/quality/screenings')
        ) {
          const body = (await response.clone().json()) as {
            data?: { summary?: string; review?: { actorName?: string } }[];
          };
          listReview = body.data?.find((item) => item.summary === summary)
            ?.review;
        }
      },
    },
    first.server,
  );
  try {
    const row = await screen.findByText(summary).then(
      (text) => text.closest('li') as HTMLElement,
    );
    const record = await within(row).findByTestId(
      'review-record',
      {},
      { timeout: 15_000 },
    );
    expect(listReview?.actorName, '列表响应随行带确认人姓名').toBe(
      'Test member',
    );
    expect(record, '刷新后仍显示那行确认记录').toHaveTextContent('Test member');
    expect(record, '页面上不显示账号 id').not.toHaveTextContent(actorId);
  } finally {
    second.unmount();
  }
}, 60_000);

it('matches the drafting outcomes card to the stats response (R-002 14, 17)', async () => {
  let statsResponse:
    | {
        total: number;
        engines: { rules: number; model: number };
        degradeReasons: Record<string, number>;
        confirmed: number;
        agreement: {
          category: { matched: number; mismatched: number };
          severity: { matched: number; mismatched: number };
        };
      }
    | undefined;
  const { beforeRequest, requests } = recordRequests();
  await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view')],
    beforeRequest,
    afterResponse: async (request, response) => {
      if (
        new URL(request.url).pathname.endsWith('/api/quality/drafting/stats')
      ) {
        const body = (await response.clone().json()) as {
          data?: typeof statsResponse;
        };
        statsResponse = body.data;
      }
    },
    prepare: async (server) => {
      // 用户最先看到的情形：全是规则版、没有模型版数据。14 个数字里尽量多造出
      // 非零值（一致与不一致各一、脱敏多条、回落原因三种非零），逐格钉住。
      const mismatched = await insertScreening(
        server,
        'needs-review',
        'Rule draft awaiting review',
        { degradeReason: 'model-disabled' },
      );
      const confirmed = await insertScreening(
        server,
        'auto',
        'Rule draft confirmed by a human',
      );
      const alsoMatched = await insertScreening(
        server,
        'auto',
        'Another rule draft confirmed as screened',
      );
      await insertScreening(server, 'auto', 'Rule draft after a timeout', {
        degradeReason: 'timeout',
        redacted: true,
      });
      await insertScreening(server, 'auto', 'Rule draft from unusable output', {
        degradeReason: 'invalid-output',
        redacted: true,
      });
      // 两条确认与草稿一致、一条在类别与严重度上都不一致：一致与不一致的数字
      // 不相等，任何一格显示错行都会被逐格对照抓住。
      await insertReview(server, confirmed, 'dimension', 'minor');
      await insertReview(server, alsoMatched, 'dimension', 'minor');
      await insertReview(server, mismatched, 'function', 'critical');
    },
  });

  const card = await screen.findByTestId('drafting-stats');
  const statsCalls = paths(requests, '/api/quality/drafting/stats', 'GET');
  await waitFor(() => expect(statsCalls.length).toBeGreaterThan(0));
  // 请求带上了统计区间。
  const statsQuery = new URLSearchParams(statsCalls[0]!.search);
  expect(statsQuery.get('from')).toBeTruthy();
  expect(statsQuery.get('to')).toBeTruthy();
  await waitFor(() => expect(statsResponse).toBeDefined());
  const stats = statsResponse!;
  expectStat(card, enUS.quality.drafting.total, stats.total);
  expectStat(card, enUS.quality.drafting.rules, stats.engines.rules);
  expectStat(card, enUS.quality.drafting.model, stats.engines.model);
  expectStat(card, enUS.quality.drafting.confirmed, stats.confirmed);
  expectStat(
    card,
    enUS.quality.drafting.categoryMatched,
    stats.agreement.category.matched,
  );
  expectStat(
    card,
    enUS.quality.drafting.categoryMismatched,
    stats.agreement.category.mismatched,
  );
  expectStat(
    card,
    enUS.quality.drafting.severityMatched,
    stats.agreement.severity.matched,
  );
  expectStat(
    card,
    enUS.quality.drafting.severityMismatched,
    stats.agreement.severity.mismatched,
  );
  expectStat(card, enUS.quality.drafting.redacted, stats.redacted);
  expectStat(
    card,
    enUS.quality.screenings.degrade['model-disabled'],
    stats.degradeReasons['model-disabled'],
  );
  expectStat(
    card,
    enUS.quality.screenings.degrade['model-not-configured'],
    stats.degradeReasons['model-not-configured'],
  );
  expectStat(
    card,
    enUS.quality.screenings.degrade['model-error'],
    stats.degradeReasons['model-error'],
  );
  expectStat(
    card,
    enUS.quality.screenings.degrade.timeout,
    stats.degradeReasons.timeout,
  );
  expectStat(
    card,
    enUS.quality.screenings.degrade['invalid-output'],
    stats.degradeReasons['invalid-output'],
  );
  // 一致与不一致造出了不同的值：把任何一格换成另一格的值，上面的逐格对照都会红。
  expect(stats.agreement.category.matched).not.toBe(
    stats.agreement.category.mismatched,
  );
});

it('keeps the last drafting numbers with a visible stale notice and a retry when a refresh fails', async () => {
  const user = userEvent.setup();
  const { beforeRequest, requests } = recordRequests();
  let failStats = false;
  await renderAuthenticatedClient(<QualityPage />, {
    route: '/quality',
    locale: 'en-US',
    member: true,
    grants: [fqcGrant('view')],
    beforeRequest: async (request) => {
      await beforeRequest(request);
      if (
        failStats &&
        new URL(request.url).pathname.endsWith('/api/quality/drafting/stats')
      ) {
        throw new Error('stats endpoint down');
      }
    },
    prepare: async (server) => {
      await insertScreening(server, 'auto', 'A rule draft behind the numbers');
    },
  });

  // 第一次读取成功：数字出现。
  const card = await screen.findByTestId('drafting-stats');
  await waitFor(() => expectStat(card, enUS.quality.drafting.total, 1));
  const readsAfterFirstLoad = paths(
    requests,
    '/api/quality/drafting/stats',
    'GET',
  ).length;

  // 之后的刷新失败：旧数字还在，但要出现提示与重试入口，不能把旧数字悄悄当成当前值。
  failStats = true;
  await user.click(
    screen.getByRole('button', { name: enUS.quality.page.refresh }),
  );
  await waitFor(() =>
    expect(
      paths(requests, '/api/quality/drafting/stats', 'GET').length,
    ).toBeGreaterThan(readsAfterFirstLoad),
  );
  expect(
    await screen.findByText(enUS.quality.drafting.stale),
    '刷新失败要有提示，不能让旧数字装成当前值',
  ).toBeVisible();
  expectStat(card, enUS.quality.drafting.total, 1);
  const retry = screen.getByRole('button', { name: enUS.quality.drafting.retry });

  // 重试成功：提示消失，数字还是这一行的值。
  failStats = false;
  await user.click(retry);
  await waitFor(() =>
    expect(
      screen.queryByText(enUS.quality.drafting.stale),
    ).not.toBeInTheDocument(),
  );
  expectStat(card, enUS.quality.drafting.total, 1);
  expect(
    paths(requests, '/api/quality/drafting/stats', 'GET').length,
    '重试要真的把统计请求再发一次',
  ).toBeGreaterThan(readsAfterFirstLoad + 1);
});
