import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import { apiClientToken } from '@nocobase/app-client';
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TicketDetailDialog } from '../../client/pages/quality/TicketDetail.js';
import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-003 来源单据块：工单详情里的只读摘要。
 *
 * 有 sourceMessageId 时读那张反馈的 bizDocType / bizDocNo 再查摘要；没有来源时给
 * 类型下拉 + 单号输入 + 查询。只显示业务字段（金额、经办人、电话等不出现）。
 */
const SLOW = { timeout: 15_000 };
const TICKET_ID = 't-1';

type Answer = unknown;
let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => Answer;
const api = vi.fn((call: ApiCall) => answer(call));

function fqcGrant(...actions: string[]): AuthorizationSnapshot {
  return {
    unrestricted: false,
    permissions: [{ resource: { type: 'composite', id: 'fqc' }, actions }],
  };
}

function ticket(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: TICKET_ID,
    code: 'FQC-00000001',
    title: '尺寸超差',
    description: '客户反馈描述',
    sourceMessageId: null,
    screeningId: null,
    category: 'dimension',
    severity: 'major',
    departmentId: 'dept-1',
    departmentTitle: '装配部',
    assigneeId: null,
    assigneeName: null,
    state: 'open',
    resolution: null,
    reopenCount: 0,
    closedAt: null,
    createdAt: '2026-12-20T08:00:00.000Z',
    updatedAt: '2026-12-20T08:00:00.000Z',
    canTransition: [],
    ...overrides,
  };
}

function detailOf(row: Record<string, unknown>): Record<string, unknown> {
  return { ticket: row, reviews: [], transitions: [] };
}

const getSession = vi.fn(async () => ({ data: null }));

async function renderDetail(
  messages: typeof enUS = enUS,
): Promise<ReturnType<typeof renderWithApp>> {
  return renderWithApp(
    <AuthenticationProvider>
      <TicketDetailDialog
        ticketId={TICKET_ID}
        onClose={() => undefined}
        onChanged={() => undefined}
      />
    </AuthenticationProvider>,
    {
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: messages },
      fetch: answerApi(api),
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession });
        app.container.singleton(
          authorizationClientToken,
          (resolver) =>
            new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

const callsTo = (path: string, method?: string) =>
  api.mock.calls
    .map(([call]) => call)
    .filter(
      (call) =>
        call.path === path && (method === undefined || call.method === method),
    );

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  permissions = fqcGrant('view', 'ticket', 'maintain');
  answer = (call) => {
    if (call.path === 'authorization/permissions') return { data: permissions };
    if (call.path === `quality/tickets/${TICKET_ID}`) {
      return { data: detailOf(ticket()) };
    }
    return new Response(null, { status: 404 });
  };
});

describe('R-003 来源单据块', () => {
  it('从反馈转来的工单读反馈的两列，再按类型单号查并显示销售订单摘要', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions')
        return { data: permissions };
      if (call.path === `quality/tickets/${TICKET_ID}`) {
        return {
          data: detailOf(ticket({ sourceMessageId: 'feedback-1' })),
        };
      }
      if (call.path === 'quality/feedbacks/feedback-1') {
        return {
          data: {
            id: 'feedback-1',
            bizDocType: 'sales_order',
            bizDocNo: 'SO-2026-0001',
          },
        };
      }
      if (call.path === 'quality/tickets/source-doc') {
        return {
          data: {
            type: 'sales_order',
            docNo: 'SO-2026-0001',
            orderDate: '2026-12-01',
            status: 'ordered',
            customerName: '合成客户甲',
            lines: [
              {
                itemCode: 'M-001',
                itemName: '合成物料',
                qty: 10,
                shippedQty: 6,
                returnedQty: 2,
                // 服务端不该回；页面也不许显示。
                amount: 9999,
              },
            ],
            amount: 9999,
            handlerName: 'SECRET-HANDLER',
            contactPhone: 'phone-example',
            id: 'internal-doc-id',
          },
        };
      }
      return new Response(null, { status: 404 });
    };
    await renderDetail();
    const dialog = await screen.findByRole('dialog', {}, SLOW);
    expect(
      await within(dialog).findByText('SO-2026-0001', {}, SLOW),
    ).toBeVisible();
    expect(
      within(dialog).getByText(enUS.quality.sourceDoc.title),
    ).toBeVisible();
    expect(within(dialog).getByText('合成客户甲')).toBeVisible();
    expect(within(dialog).getByText('M-001')).toBeVisible();
    expect(within(dialog).getByText('合成物料')).toBeVisible();
    expect(within(dialog).getByText('10')).toBeVisible();
    expect(within(dialog).getByText('6')).toBeVisible();
    expect(within(dialog).getByText('2')).toBeVisible();
    expect(within(dialog).queryByText('9999')).not.toBeInTheDocument();
    expect(
      within(dialog).queryByText('SECRET-HANDLER'),
    ).not.toBeInTheDocument();
    expect(within(dialog).queryByText('phone-example')).not.toBeInTheDocument();
    const feedbackCalls = callsTo('quality/feedbacks/feedback-1', 'GET');
    expect(feedbackCalls).toHaveLength(1);
    const sourceCalls = callsTo('quality/tickets/source-doc', 'GET');
    expect(sourceCalls).toHaveLength(1);
    expect(sourceCalls[0]!.query).toMatchObject({
      type: 'sales_order',
      no: 'SO-2026-0001',
    });
  });

  it('销售订单状态按订单词条翻成中文，不起 raw 的 partially_shipped', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions')
        return { data: permissions };
      if (call.path === `quality/tickets/${TICKET_ID}`) {
        return {
          data: detailOf(ticket({ sourceMessageId: 'feedback-status' })),
        };
      }
      if (call.path === 'quality/feedbacks/feedback-status') {
        return {
          data: {
            id: 'feedback-status',
            bizDocType: 'sales_order',
            bizDocNo: 'SO-STATUS-1',
          },
        };
      }
      if (call.path === 'quality/tickets/source-doc') {
        return {
          data: {
            type: 'sales_order',
            docNo: 'SO-STATUS-1',
            orderDate: '2026-12-01',
            status: 'partially_shipped',
            customerName: '合成客户丙',
            lines: [
              {
                itemCode: 'M-009',
                itemName: '合成物料九',
                qty: 4,
                shippedQty: 2,
                returnedQty: 1,
              },
            ],
          },
        };
      }
      return new Response(null, { status: 404 });
    };
    await renderDetail(zhCN as unknown as typeof enUS);
    const dialog = await screen.findByRole('dialog', {}, SLOW);
    expect(
      await within(dialog).findByText(
        zhCN.salesOrders.status.partial,
        {},
        SLOW,
      ),
    ).toBeVisible();
    expect(
      within(dialog).queryByText('partially_shipped'),
    ).not.toBeInTheDocument();
  });

  it('从反馈转来但没登记业务单据的工单，来源块显示手选查询控件并可查询', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions')
        return { data: permissions };
      if (call.path === `quality/tickets/${TICKET_ID}`) {
        return {
          data: detailOf(ticket({ sourceMessageId: 'feedback-empty' })),
        };
      }
      if (call.path === 'quality/feedbacks/feedback-empty') {
        return {
          data: { id: 'feedback-empty', bizDocType: null, bizDocNo: null },
        };
      }
      if (call.path === 'quality/tickets/source-doc') {
        return {
          data: {
            type: 'receivable_recon',
            docNo: 'YS-EMPTY-1',
            reconDate: '2026-11-30',
            status: 'confirmed',
            customerName: '合成客户丁',
            outDocNos: ['CK-EMPTY-1'],
            returnDocNos: [],
          },
        };
      }
      return new Response(null, { status: 404 });
    };
    await renderDetail();
    const dialog = await screen.findByRole('dialog', {}, SLOW);
    expect(
      await within(dialog).findByText(
        enUS.quality.sourceDoc.emptyFeedback,
        {},
        SLOW,
      ),
    ).toBeVisible();
    expect(callsTo('quality/tickets/source-doc')).toHaveLength(0);
    await userEvent.click(
      within(dialog).getByRole('combobox', {
        name: enUS.quality.sourceDoc.typeLabel,
      }),
    );
    await userEvent.click(
      await screen.findByRole(
        'option',
        { name: enUS.feedbacks.bizDocTypes.receivable_recon },
        SLOW,
      ),
    );
    await userEvent.type(
      within(dialog).getByRole('textbox', {
        name: enUS.quality.sourceDoc.docNoLabel,
      }),
      'YS-EMPTY-1',
    );
    await userEvent.click(
      within(dialog).getByRole('button', {
        name: enUS.quality.sourceDoc.query,
      }),
    );
    expect(
      await within(dialog).findByText('YS-EMPTY-1', {}, SLOW),
    ).toBeVisible();
    expect(
      within(dialog).getByText(enUS.reconciliation.status.confirmed),
    ).toBeVisible();
    expect(within(dialog).queryByText('confirmed')).not.toBeInTheDocument();
    expect(
      callsTo('quality/tickets/source-doc', 'GET')[0]!.query,
    ).toMatchObject({ type: 'receivable_recon', no: 'YS-EMPTY-1' });
  });

  it('销售退货单状态按退货词条显示，不起 raw 的 posted', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions')
        return { data: permissions };
      if (call.path === `quality/tickets/${TICKET_ID}`) {
        return {
          data: detailOf(ticket({ sourceMessageId: 'feedback-return' })),
        };
      }
      if (call.path === 'quality/feedbacks/feedback-return') {
        return {
          data: {
            id: 'feedback-return',
            bizDocType: 'sales_return',
            bizDocNo: 'TH-RETURN-1',
          },
        };
      }
      if (call.path === 'quality/tickets/source-doc') {
        return {
          data: {
            type: 'sales_return',
            docNo: 'TH-RETURN-1',
            returnDate: '2026-12-02',
            status: 'posted',
            customerName: '合成客户戊',
            lines: [
              { itemCode: 'M-010', itemName: '合成物料十', returnQty: 1 },
            ],
          },
        };
      }
      return new Response(null, { status: 404 });
    };
    await renderDetail();
    const dialog = await screen.findByRole('dialog', {}, SLOW);
    expect(
      await within(dialog).findByText('TH-RETURN-1', {}, SLOW),
    ).toBeVisible();
    expect(
      within(dialog).getByText(enUS.returns.status.posted),
    ).toBeVisible();
    expect(within(dialog).queryByText('posted')).not.toBeInTheDocument();
  });

  it('反馈里登记的是采购订单时显示暂不支持，不发来源查询', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions')
        return { data: permissions };
      if (call.path === `quality/tickets/${TICKET_ID}`) {
        return {
          data: detailOf(ticket({ sourceMessageId: 'feedback-po' })),
        };
      }
      if (call.path === 'quality/feedbacks/feedback-po') {
        return {
          data: {
            id: 'feedback-po',
            bizDocType: 'purchase_order',
            bizDocNo: 'PO-2026-0001',
          },
        };
      }
      return new Response(null, { status: 404 });
    };
    await renderDetail();
    const dialog = await screen.findByRole('dialog', {}, SLOW);
    expect(
      await within(dialog).findByText(
        enUS.quality.sourceDoc.purchaseUnsupported,
        {},
        SLOW,
      ),
    ).toBeVisible();
    expect(callsTo('quality/tickets/source-doc')).toHaveLength(0);
  });

  it('没有来源时手选类型填单号查询，显示应收对账单摘要', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions')
        return { data: permissions };
      if (call.path === `quality/tickets/${TICKET_ID}`) {
        return { data: detailOf(ticket()) };
      }
      if (call.path === 'quality/tickets/source-doc') {
        return {
          data: {
            type: 'receivable_recon',
            docNo: 'YS-2026-0001',
            reconDate: '2026-11-30',
            status: 'confirmed',
            customerName: '合成客户乙',
            outDocNos: ['CK-1', 'CK-2'],
            returnDocNos: ['RK-1'],
            amount: 8888,
            handlerName: 'SECRET-HANDLER',
          },
        };
      }
      return new Response(null, { status: 404 });
    };
    await renderDetail();
    const dialog = await screen.findByRole('dialog', {}, SLOW);
    await userEvent.click(
      await within(dialog).findByRole(
        'combobox',
        { name: enUS.quality.sourceDoc.typeLabel },
        SLOW,
      ),
    );
    await userEvent.click(
      await screen.findByRole(
        'option',
        { name: enUS.feedbacks.bizDocTypes.receivable_recon },
        SLOW,
      ),
    );
    await userEvent.type(
      within(dialog).getByRole('textbox', {
        name: enUS.quality.sourceDoc.docNoLabel,
      }),
      'YS-2026-0001',
    );
    await userEvent.click(
      within(dialog).getByRole('button', {
        name: enUS.quality.sourceDoc.query,
      }),
    );
    expect(
      await within(dialog).findByText('YS-2026-0001', {}, SLOW),
    ).toBeVisible();
    expect(within(dialog).getByText('合成客户乙')).toBeVisible();
    expect(within(dialog).getByText('CK-1')).toBeVisible();
    expect(within(dialog).getByText('CK-2')).toBeVisible();
    expect(within(dialog).getByText('RK-1')).toBeVisible();
    expect(within(dialog).queryByText('8888')).not.toBeInTheDocument();
    expect(
      within(dialog).queryByText('SECRET-HANDLER'),
    ).not.toBeInTheDocument();
    expect(
      callsTo('quality/tickets/source-doc', 'GET')[0]!.query,
    ).toMatchObject({
      type: 'receivable_recon',
      no: 'YS-2026-0001',
    });
  });

  it('手选采购订单点查询显示暂不支持，不发请求', async () => {
    await renderDetail();
    const dialog = await screen.findByRole('dialog', {}, SLOW);
    await userEvent.click(
      await within(dialog).findByRole(
        'combobox',
        { name: enUS.quality.sourceDoc.typeLabel },
        SLOW,
      ),
    );
    await userEvent.click(
      await screen.findByRole(
        'option',
        { name: enUS.feedbacks.bizDocTypes.purchase_order },
        SLOW,
      ),
    );
    await userEvent.type(
      within(dialog).getByRole('textbox', {
        name: enUS.quality.sourceDoc.docNoLabel,
      }),
      'PO-1',
    );
    await userEvent.click(
      within(dialog).getByRole('button', {
        name: enUS.quality.sourceDoc.query,
      }),
    );
    expect(
      await within(dialog).findByText(
        enUS.quality.sourceDoc.purchaseUnsupported,
        {},
        SLOW,
      ),
    ).toBeVisible();
    expect(callsTo('quality/tickets/source-doc')).toHaveLength(0);
  });

  it('查不到时显示没找到', async () => {
    answer = (call) => {
      if (call.path === 'authorization/permissions')
        return { data: permissions };
      if (call.path === `quality/tickets/${TICKET_ID}`) {
        return { data: detailOf(ticket()) };
      }
      if (call.path === 'quality/tickets/source-doc') {
        return { data: null };
      }
      return new Response(null, { status: 404 });
    };
    await renderDetail();
    const dialog = await screen.findByRole('dialog', {}, SLOW);
    await userEvent.type(
      await within(dialog).findByRole(
        'textbox',
        { name: enUS.quality.sourceDoc.docNoLabel },
        SLOW,
      ),
      'SO-NOT-EXIST',
    );
    await userEvent.click(
      within(dialog).getByRole('button', {
        name: enUS.quality.sourceDoc.query,
      }),
    );
    expect(
      await within(dialog).findByText(
        enUS.quality.sourceDoc.notFound,
        {},
        SLOW,
      ),
    ).toBeVisible();
  });

  it('只持查看权限的人看不到来源单据块，也不发相关请求', async () => {
    permissions = fqcGrant('view');
    answer = (call) => {
      if (call.path === 'authorization/permissions')
        return { data: permissions };
      if (call.path === `quality/tickets/${TICKET_ID}`) {
        return {
          data: detailOf(ticket({ sourceMessageId: 'feedback-hidden' })),
        };
      }
      return new Response(null, { status: 404 });
    };
    await renderDetail();
    const dialog = await screen.findByRole('dialog', {}, SLOW);
    expect(
      await within(dialog).findByText(
        enUS.quality.tickets.fields.department,
        {},
        SLOW,
      ),
    ).toBeVisible();
    expect(
      within(dialog).queryByText(enUS.quality.sourceDoc.title),
    ).not.toBeInTheDocument();
    expect(callsTo('quality/feedbacks/feedback-hidden')).toHaveLength(0);
    expect(callsTo('quality/tickets/source-doc')).toHaveLength(0);
  });
});
