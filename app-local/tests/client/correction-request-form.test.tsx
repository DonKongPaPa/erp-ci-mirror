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
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CorrectionRequestButton } from '../../client/components/erp/correction-request-dialog';
import { CorrectionDetailList } from '../../client/components/erp/correction-records';
import {
  correctionFieldsOf,
  type CorrectionFieldSpec,
} from '../../client/components/erp/correction-shared';
import zhCN from '../../client/locales/zh-CN.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * 申请更正表单的字段选择改造：字段清单由调用方传入（中文标签 + 键 + 类型 + 当前值），
 * 测试里全是编造的单号与字段值。断言钉的是「不给程序员用的表单」这条用户反馈。
 */
const T = 15_000;
const WAIT = { timeout: T };

const FIELDS: readonly CorrectionFieldSpec[] = [
  { fieldKey: 'orderDate', label: '订单日期', fieldType: 'date', rawValue: '2026-11-20' },
  { fieldKey: 'discountAmount', label: '折扣金额', fieldType: 'number', rawValue: 120.5 },
  {
    fieldKey: 'warehouseId', label: '仓库', fieldType: 'select', rawValue: 'w1',
    options: [
      { value: 'w1', label: '主仓库' },
      { value: 'w2', label: '备用仓库' },
    ],
  },
  { fieldKey: 'contactName', label: '联系人', fieldType: 'text', rawValue: '旧联系人' },
  { fieldKey: 'contactPhone', label: '联系电话', fieldType: 'text', rawValue: '000-1111' },
  { fieldKey: 'deliveryAddress', label: '交货地址', fieldType: 'text', rawValue: '旧地址' },
  { fieldKey: 'projectCode', label: '项目', fieldType: 'text', rawValue: 'OLD-PRJ' },
  { fieldKey: 'remark', label: '备注', fieldType: 'text', rawValue: '旧文本' },
];

const A_LABELS = ['联系人', '联系电话', '交货地址', '项目', '备注'];
const B_LABELS = ['订单日期', '折扣金额', '仓库'];

const grants: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    {
      resource: { type: 'composite', id: 'documentCorrections' },
      actions: ['request', 'view', 'review'],
    },
  ],
};

let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: grants }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

async function openDialog(fields: readonly CorrectionFieldSpec[] = FIELDS) {
  renderWithApp(
    <AuthenticationProvider>
      <CorrectionRequestButton
        docType='purchaseOrders'
        docId='o1'
        fields={fields}
      />
    </AuthenticationProvider>,
    {
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: zhCN },
      fetch: answerApi(api),
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession });
        app.container.singleton(
          authorizationClientToken,
          (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
  const user = userEvent.setup();
  const button = await screen.findByTestId('correction-request-button', {}, WAIT);
  await waitFor(() => expect(button).toBeEnabled(), WAIT);
  await user.click(button);
  const dialog = await screen.findByRole('dialog', {}, WAIT);
  return { user, dialog };
}

async function chooseField(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
  label: string,
): Promise<void> {
  const combo = within(dialog).getByRole('combobox', {
    name: zhCN.documentCorrections.request.field,
  });
  await user.click(combo);
  await user.click(await screen.findByRole('option', { name: label }, WAIT));
}

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = () => new Response(null, { status: 404 });
});

describe('申请更正表单：选字段（R-080 后续）', () => {
  it('字段下拉只列该单据的 A 类字段：B 类日期 / 折扣 / 仓库不出现', async () => {
    const { user, dialog } = await openDialog();
    const combo = await within(dialog).findByRole('combobox', {
      name: zhCN.documentCorrections.request.field,
    });
    // combo 已经等到，说明对话框内容已稳定；这里断言的是同一处没有可手打的文本框。
    expect(
      within(dialog).queryByRole('textbox', {
        name: zhCN.documentCorrections.request.field,
      }),
    ).toBeNull();

    await user.click(combo);
    for (const label of A_LABELS)
      expect(
        await screen.findByRole('option', { name: label }, WAIT),
      ).toBeVisible();
    for (const label of B_LABELS)
      expect(screen.queryByRole('option', { name: label })).toBeNull();
    expect(
      screen.queryByRole('option', { name: 'orderDate' }),
    ).toBeNull();
  });

  it('选了字段后「改前」自动带出当前值且只读', async () => {
    const { user, dialog } = await openDialog();
    await chooseField(user, dialog, '备注');

    // 选中后触发器上也要显示中文标签，不能回落成内部键。
    const combo = await within(dialog).findByRole('combobox', {
      name: zhCN.documentCorrections.request.field,
    });
    expect(combo).toHaveTextContent('备注');
    expect(combo).not.toHaveTextContent('remark');

    const before = await within(dialog).findByLabelText(
      zhCN.documentCorrections.request.before,
    );
    expect(before).toHaveValue('旧文本');
    expect(before).toHaveAttribute('readonly');
  });

  it('A 类字段的「改后」是可输入的文本框', async () => {
    const { user, dialog } = await openDialog();
    await chooseField(user, dialog, '备注');
    const after = await within(dialog).findByLabelText(
      zhCN.documentCorrections.request.after,
    );
    expect(after.tagName).toBe('INPUT');
    expect(after).not.toHaveAttribute('readonly');
    expect(after).not.toBeDisabled();
  });

  it('底部两句说明：只改描述性表头、其他字段的替代路径', async () => {
    const { dialog } = await openDialog();
    expect(
      await within(dialog).findByText(
        zhCN.documentCorrections.request.detailNotSupported,
        {},
        WAIT,
      ),
    ).toBeVisible();
    expect(
      await within(dialog).findByText(
        zhCN.documentCorrections.request.fieldLimits,
        {},
        WAIT,
      ),
    ).toBeVisible();
  });
});

describe('详情字段清单派生', () => {
  it('没有字段键或没有当前值的字段不进选择列表', () => {
    const specs = correctionFieldsOf([
      { label: '没有键', value: 'x' },
      { label: '有键没有当前值', value: 'x', fieldKey: 'remark' },
      {
        label: '完整字段',
        value: 'x',
        fieldKey: 'orderDate',
        fieldType: 'date',
        rawValue: '2026-11-20',
      },
      {
        label: '空值也可选',
        value: '—',
        fieldKey: 'warehouseId',
        rawValue: null,
      },
    ]);
    expect(specs.map((spec) => spec.fieldKey)).toEqual(['orderDate', 'warehouseId']);
    expect(specs[0]).toMatchObject({ label: '完整字段', fieldType: 'date' });
    expect(specs[1]).toMatchObject({ label: '空值也可选', fieldType: 'text', rawValue: null });
  });
});

describe('更正记录里的字段标签', () => {
  it('明细用中文标签显示，不直接上屏内部键', async () => {
    await renderWithApp(
      <CorrectionDetailList
        details={[{ field: 'orderDate', before: '旧日期', after: '新日期' }]}
        fields={FIELDS}
      />,
      {
        namespace: packageMetadata.name,
        namespaces: { [packageMetadata.name]: zhCN },
        fetch: answerApi(api),
      },
    );
    const list = screen.getByTestId('correction-details');
    expect(list).toHaveTextContent('订单日期');
    expect(list).not.toHaveTextContent('orderDate');
  });

  it('服务端返回 { changed: [...] } 包装时也能显示改前改后', async () => {
    await renderWithApp(
      <CorrectionDetailList
        details={{
          changed: [{ field: 'remark', before: '旧文本', after: '新文本' }],
        }}
        fields={FIELDS}
      />,
      {
        namespace: packageMetadata.name,
        namespaces: { [packageMetadata.name]: zhCN },
        fetch: answerApi(api),
      },
    );
    const list = screen.getByTestId('correction-details');
    expect(list).toHaveTextContent('备注');
    expect(list).toHaveTextContent('旧文本');
    expect(list).toHaveTextContent('新文本');
  });
});
