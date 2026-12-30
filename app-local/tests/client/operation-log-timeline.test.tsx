import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { OperationLogPanel } from '../../client/components/erp/operation-log-panel.js';
import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';

/**
 * 操作记录时间线：验收只认展示形态与展示层翻译，服务端仍存原始键。
 * 假接口逐键照 operation-logs-schemas.ts，不比真服务端宽松。
 */
const T = 15_000;
const WAIT = { timeout: T };
const NOW = '2026-11-30T08:00:00.000Z';

interface Log {
  readonly id: string;
  readonly at: string;
  readonly actor: { readonly actorId: string; readonly actorName: string };
  readonly docType: string;
  readonly docId: string | null;
  readonly docNo: string | null;
  readonly action: string;
  readonly changeSummary: unknown;
  readonly reason: string | null;
  readonly requestId: string;
}

/** 截图 QG-20261130-0003 里的六字段 + 两枚举，外加一个映射表外的字段做兜底。 */
const detailed: Log = {
  id: 'detail',
  at: NOW,
  actor: { actorId: 'u1', actorName: 'Sample Operator' },
  docType: 'purchaseRequests',
  docId: 'r1',
  docNo: 'QG-20261130-0003',
  action: 'submit',
  changeSummary: {
    changed: [
      { field: 'status', before: 'draft', after: 'approving' },
      { field: 'totalQty', changed: true },
      { field: 'requestDate', before: undefined, after: '2026-11-30' },
      { field: 'requiredDate', before: undefined, after: '2026-12-29' },
      { field: 'departmentId', changed: true },
      { field: 'requesterUserId', changed: true },
      {
        field: 'description',
        before: undefined,
        after: '界面检查 请购 20261130',
      },
      { field: 'mysteryField', changed: true },
    ],
  },
  reason: 'BecauseText',
  requestId: 'req-detail',
};

/** 外部审查截图里的裸字段：内部 id、ISO 时刻与未翻译的状态码。 */
const RAW_DOC_NO = 'CG-20261130-0007';
const STOCK_DOC_ID = 'ebd465fd-a236-409e-9a4f-42a3e73720be';
const SUPPLY_ID = 'ab99aa3f-a766-443e-a708-89198a3b2a3a';
const SUBMITTED_AT = '2026-11-29T18:08:24.511Z';
const rawFields: Log = {
  ...detailed,
  id: 'raw-fields',
  docNo: RAW_DOC_NO,
  changeSummary: {
    changed: [
      { field: 'stockDocId', after: STOCK_DOC_ID },
      { field: 'supplyId', after: SUPPLY_ID },
      { field: 'settlementCode', after: 'STL-07' },
      { field: 'submittedAt', after: SUBMITTED_AT },
      { field: 'payableTotal', after: 1288.5 },
      { field: 'taxIncludedTotal', after: 1400 },
      { field: 'status', before: 'draft', after: 'ordered' },
    ],
  },
};

const correctionLog: Log = {
  ...detailed,
  id: 'correction-log',
  docType: 'salesOrders',
  docId: 'so-1',
  docNo: 'XS-20261222-0005',
  action: 'correct',
  changeSummary: {
    changed: [
      { field: 'contactPhone', before: '000-1111', after: '000-2222' },
    ],
  },
  reason: '客户来电更正联系电话',
};

/** R-099：FQC 详情的创建记录，场景与检验日期要翻译成中英文名，不显示原始键。 */
const fqcLog: Log = {
  ...detailed,
  id: 'fqc-log',
  docType: 'inspectionOrders',
  docId: 'fqc-1',
  docNo: 'JY-20261223-0001',
  action: 'create',
  changeSummary: {
    changed: [
      { field: 'scene', before: null, after: 'fqc' },
      { field: 'inspectionDate', before: null, after: '2026-12-23' },
    ],
  },
  reason: null,
};

const namespace = '@nocobase/operation-log-timeline-test';
const namespaces = {
  [namespace]: {
    'en-US': async () => ({ default: enUS }),
    'zh-CN': async () => ({ default: zhCN }),
  },
};
const options = { namespace, namespaces };

let forcedStatus: number | undefined;
const api = vi.fn((call: ApiCall) => {
  if (call.path.startsWith('operation-logs/')) {
    if (forcedStatus !== undefined)
      return new Response(null, { status: forcedStatus });
    if (call.path.includes('/raw'))
      return { items: [rawFields], total: 1, page: 1, pageSize: 20 };
    if (call.path.includes('/correct'))
      return { items: [correctionLog], total: 1, page: 1, pageSize: 20 };
    if (call.path.includes('/fqc'))
      return { items: [fqcLog], total: 1, page: 1, pageSize: 20 };
    if (call.query?.page === '2')
      return {
        items: [{ ...detailed, id: 'page-2', docNo: 'QG-PAGE-2' }],
        total: 21,
        page: 2,
        pageSize: 20,
      };
    return { items: [detailed], total: 21, page: 1, pageSize: 20 };
  }
  return new Response(null, { status: 404 });
});

async function renderPanel(locale: 'en-US' | 'zh-CN' = 'en-US') {
  return renderWithApp(
    <OperationLogPanel docType='purchaseRequests' docId='r1' />,
    { ...options, locale, fetch: answerApi(api) },
  );
}

async function renderRawPanel(locale: 'en-US' | 'zh-CN' = 'zh-CN') {
  return renderWithApp(
    <OperationLogPanel docType='purchaseOrders' docId='raw' />,
    { ...options, locale, fetch: answerApi(api) },
  );
}

async function renderCorrectionPanel(locale: 'en-US' | 'zh-CN' = 'zh-CN') {
  return renderWithApp(
    <OperationLogPanel docType='salesOrders' docId='correct' />,
    { ...options, locale, fetch: answerApi(api) },
  );
}

async function renderFqcPanel(locale: 'en-US' | 'zh-CN' = 'zh-CN') {
  return renderWithApp(
    <OperationLogPanel docType='inspectionOrders' docId='fqc' />,
    { ...options, locale, fetch: answerApi(api) },
  );
}

describe('operation log timeline (R-079)', () => {
  beforeEach(() => {
    api.mockClear();
    forcedStatus = undefined;
  });

  it('renders a timeline with markers, never a table', async () => {
    await renderPanel();
    // 先等到记录真的出现在页面上，再做「不存在」断言，避免空断言。
    expect(
      await screen.findByText('QG-20261130-0003', {}, WAIT),
    ).toBeVisible();

    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryAllByRole('columnheader')).toHaveLength(0);
    expect(
      document.querySelectorAll('[data-slot="timeline-icon"]').length,
    ).toBeGreaterThan(0);
    expect(
      document.querySelectorAll('[data-slot="operation-log-item"]').length,
    ).toBe(1);
  });

  it('keeps all six pieces of information visible', async () => {
    await renderPanel();
    // 先等到记录真的出现在页面上，再做「不存在」断言，避免空断言。
    expect(
      await screen.findByText('QG-20261130-0003', {}, WAIT),
    ).toBeVisible();

    const expectedAt = new Intl.DateTimeFormat('en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Shanghai',
    }).format(new Date(NOW));
    expect(screen.getByText(expectedAt)).toBeVisible();
    expect(screen.getByText('Sample Operator')).toBeVisible();
    expect(screen.getByText(enUS.operationLog.actions.submit)).toBeVisible();
    expect(screen.getByText('QG-20261130-0003')).toBeVisible();
    expect(screen.getByText(/Draft.*Approving/u)).toBeVisible();
    expect(screen.getByText('BecauseText')).toBeVisible();
  });

  it('translates change field names and leaves no raw field keys on screen', async () => {
    await renderPanel('zh-CN');
    // 先等到记录真的出现在页面上，再做「不存在」断言，避免空断言。
    expect(
      await screen.findByText('QG-20261130-0003', {}, WAIT),
    ).toBeVisible();

    for (const chinese of [
      '状态',
      '总数量',
      '请购日期',
      '需求日期',
      '请购部门',
      '请购人',
      '请购说明',
    ]) {
      expect(screen.getByText(chinese)).toBeVisible();
    }
    for (const rawKey of [
      'status',
      'totalQty',
      'requestDate',
      'requiredDate',
      'departmentId',
      'requesterUserId',
      'description',
    ]) {
      expect(screen.queryByText(new RegExp(rawKey, 'u'))).toBeNull();
    }
    expect(zhCN.operationLog.fields.changeSummary).toBe('变更明细');
  });

  it('translates enum values in change details', async () => {
    await renderPanel('zh-CN');
    // 先等到记录真的出现在页面上，再做「不存在」断言，避免空断言。
    expect(
      await screen.findByText('QG-20261130-0003', {}, WAIT),
    ).toBeVisible();

    expect(screen.getByText(/草稿.*审批中/u)).toBeVisible();
    expect(screen.queryByText(/draft/iu)).toBeNull();
    expect(screen.queryByText(/approving/iu)).toBeNull();
  });

  it('falls back to the raw key for a field outside the mapping table', async () => {
    await renderPanel('zh-CN');
    // 先等到记录真的出现在页面上，再做「不存在」断言，避免空断言。
    expect(
      await screen.findByText('QG-20261130-0003', {}, WAIT),
    ).toBeVisible();

    expect(screen.getByText('mysteryField')).toBeVisible();
  });

  it('never shows raw field keys, bare UUIDs or ISO instants from change details', async () => {
    await renderRawPanel('zh-CN');
    // 先等到这条记录真的出现在页面上，再做「不存在」断言，避免空断言。
    expect(await screen.findByText(RAW_DOC_NO, {}, WAIT)).toBeVisible();

    // 字段名全部走映射表，不再把 stockDocId 这类内部键直接上屏。
    for (const label of [
      '库存单据', '供货单位', '结算方式', '提交时间', '应付金额', '含税总额', '状态',
    ]) {
      expect(screen.getByText(label), `${label} 应在变更明细里`).toBeVisible();
    }
    for (const rawKey of [
      'stockDocId', 'supplyId', 'settlementCode', 'submittedAt', 'payableTotal', 'taxIncludedTotal',
    ]) {
      expect(screen.queryByText(new RegExp(rawKey, 'u')), `${rawKey} 不该上屏`).toBeNull();
    }
    // UUID 与 ISO 时刻都不原样上屏；状态值 ordered 也要翻译。
    for (const raw of [STOCK_DOC_ID, SUPPLY_ID, SUBMITTED_AT]) {
      expect(screen.queryByText(new RegExp(raw, 'u')), `${raw} 不该上屏`).toBeNull();
    }
    expect(screen.queryByText(/ordered/u)).toBeNull();
    expect(screen.getByText(/草稿.*已下单/u)).toBeVisible();
    const formatted = new Intl.DateTimeFormat('zh-CN', {
      dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai',
    }).format(new Date(SUBMITTED_AT));
    expect(
      screen.getByText(formatted, { exact: false }),
      '时刻按 Asia/Shanghai 格式化',
    ).toBeVisible();
  });

  it('translates correction action and fields instead of showing raw codes', async () => {
    await renderCorrectionPanel('zh-CN');
    expect(
      await screen.findByText('XS-20261222-0005', {}, WAIT),
    ).toBeVisible();
    expect(screen.getByText(zhCN.operationLog.actions.correct)).toBeVisible();
    expect(screen.getByText(zhCN.documentCorrections.fieldLabels.contactPhone)).toBeVisible();
    expect(screen.getByText(/000-1111.*000-2222/u)).toBeVisible();
    expect(screen.queryByText(/contactPhone/u)).toBeNull();
    expect(document.body.textContent).not.toContain('correct');
  });

  it('translates FQC scene and inspection date instead of showing raw field keys and enum codes', async () => {
    await renderFqcPanel('zh-CN');
    expect(await screen.findByText('JY-20261223-0001', {}, WAIT)).toBeVisible();
    expect(screen.getByText('场景')).toBeVisible();
    expect(screen.getByText(/—\s*→\s*成品检验/u)).toBeVisible();
    expect(screen.getByText('检验日期')).toBeVisible();
    expect(screen.getByText(/—\s*→\s*2026-12-23/u)).toBeVisible();
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('scene');
    expect(text).not.toContain('inspectionDate');
    expect(text).not.toMatch(/\bfqc\b/u);
  });

  it('translates FQC scene and inspection date in English too', async () => {
    await renderFqcPanel('en-US');
    expect(await screen.findByText('JY-20261223-0001', {}, WAIT)).toBeVisible();
    expect(screen.getByText('Scene')).toBeVisible();
    expect(screen.getByText(/—\s*→\s*FQC/u)).toBeVisible();
    expect(screen.getByText('Inspection date')).toBeVisible();
    expect(screen.getByText(/—\s*→\s*2026-12-23/u)).toBeVisible();
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('scene');
    expect(text).not.toContain('inspectionDate');
    expect(text).not.toMatch(/\bfqc\b/u);
  });

  it('requests the next page and shows its rows', async () => {
    const user = userEvent.setup();
    await renderPanel();
    expect(await screen.findByText('QG-20261130-0003', {}, WAIT)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Go to next page' }));
    await waitFor(
      () => expect(screen.getByText('QG-PAGE-2')).toBeVisible(),
      WAIT,
    );
    await waitFor(
      () =>
        expect(
          api.mock.calls
            .map(([call]) => call)
            .filter(
              (call) =>
                call.path.startsWith('operation-logs/doc/') &&
                call.query?.page === '2',
            ),
        ).toHaveLength(1),
      WAIT,
    );
    expect(screen.queryByText('QG-20261130-0003')).toBeNull();
  });

  it.each([403, 404])(
    'shows only one explanation on %i and never any record content',
    async (status) => {
      forcedStatus = status;
      await renderPanel();
      const expected =
        status === 403
          ? enUS.operationLog.forbidden
          : enUS.operationLog.notFound;
      expect(await screen.findByText(expected, {}, WAIT)).toBeVisible();
      expect(screen.queryByText('QG-20261130-0003')).toBeNull();
      expect(screen.queryByText('Sample Operator')).toBeNull();
      expect(screen.queryByText('BecauseText')).toBeNull();
      expect(
        document.querySelector('[data-slot="operation-log-item"]'),
      ).toBeNull();
    },
  );
});
