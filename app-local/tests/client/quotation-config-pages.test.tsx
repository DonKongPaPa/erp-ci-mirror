import { apiClientToken } from '@nocobase/app-client';
import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
  type AuthorizationSnapshot,
} from '@nocobase/app-plugin-authorization/client';
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';
import QuotationFormulaEditPage from '../../client/pages/quotation-formulas/edit.js';
import QuotationFormulaListPage from '../../client/pages/quotation-formulas/index.js';
import QuotationFormulaNewPage from '../../client/pages/quotation-formulas/new.js';
import QuotationParamEditPage from '../../client/pages/quotation-params/edit.js';
import QuotationParamListPage from '../../client/pages/quotation-params/index.js';
import QuotationParamNewPage from '../../client/pages/quotation-params/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * R-022 复刻补齐第 7 条：报价参数与报价公式两页。真实的应用 hook 与路由容器，
 * 只把 HTTP 换成夹具；示例数据一律编造。显隐按 `quotationConfigs` 的动作，不按角色名。
 */
const T = 15_000;
const WAIT = { timeout: T };
const manager: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const viewer: AuthorizationSnapshot = {
  unrestricted: false,
  permissions: [
    { resource: { type: 'composite', id: 'quotationConfigs' }, actions: ['view'] },
  ],
};

const copy = {
  quotationParams: enUS.quotationParams,
  quotationFormulas: enUS.quotationFormulas,
};

const param = (overrides: Record<string, unknown> = {}) => ({
  id: 'p1',
  name: 'Sample thickness',
  unit: 'mm',
  inputMode: 'manual',
  minValue: 1.5,
  maxValue: 2.25,
  createdAt: '2026-12-01T02:00:00.000Z',
  updatedAt: '2026-12-01T02:00:00.000Z',
  ...overrides,
});

const formula = (overrides: Record<string, unknown> = {}) => ({
  id: 'f1',
  name: 'Sample unit price',
  itemId: 'i1',
  item: {
    id: 'i1',
    code: 'ITEM-1',
    name: 'Sample item',
    spec: '10x20',
    unitCode: 'PCS',
  },
  resultCode: 'unit_price',
  decimalPlaces: '2',
  expression: 'qty * price',
  remark: 'Sample remark',
  files: [
    { id: 'file-1', name: 'sample.pdf', contentType: 'application/pdf', size: 10 },
  ],
  createdAt: '2026-12-01T02:00:00.000Z',
  updatedAt: '2026-12-01T02:00:00.000Z',
  ...overrides,
});

const page = (...items: Record<string, unknown>[]) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
});

let permissions: AuthorizationSnapshot;
let answer: (call: ApiCall) => unknown;
const api = vi.fn((call: ApiCall) =>
  call.path === 'authorization/permissions'
    ? { data: permissions }
    : answer(call),
);
const getSession = vi.fn(async () => ({ data: null }));

async function renderAt(route: string, grants: AuthorizationSnapshot) {
  permissions = grants;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/quotation-params' element={<QuotationParamListPage />}>
          <Route path='new' element={<QuotationParamNewPage />} />
          <Route path=':paramId/edit' element={<QuotationParamEditPage />} />
        </Route>
        <Route path='/quotation-formulas' element={<QuotationFormulaListPage />}>
          <Route path='new' element={<QuotationFormulaNewPage />} />
          <Route path=':formulaId/edit' element={<QuotationFormulaEditPage />} />
        </Route>
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: { ...enUS, ...copy } },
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

const calls = (method: string) =>
  api.mock.calls.map(([call]) => call).filter((call) => call.method === method);
const notFound = () => new Response(null, { status: 404 });

beforeEach(() => {
  api.mockClear();
  getSession.mockClear();
  answer = notFound;
});

describe('报价参数页', () => {
  it('readers see rows but no write entries; writers see the new button and row actions', async () => {
    answer = (call) =>
      call.method === 'GET' && call.path === 'quotation-params'
        ? page(param())
        : notFound();
    await renderAt('/quotation-params', viewer);
    expect(await screen.findByText('Sample thickness', {}, WAIT)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: copy.quotationParams.actions.new }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Actions for Sample thickness' }),
    ).not.toBeInTheDocument();

    await renderAt('/quotation-params', manager);
    expect(
      await screen.findByRole('button', { name: copy.quotationParams.actions.new }, WAIT),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: 'Actions for Sample thickness' }, WAIT),
    ).toBeInTheDocument();
    const listCall = calls('GET').find((call) => call.path === 'quotation-params');
    expect(listCall?.query).toMatchObject({ page: '1', pageSize: '20' });
  });

  it('creates with the input mode defaulting to manual', async () => {
    answer = (call) =>
      call.method === 'POST' && call.path === 'quotation-params'
        ? param({ id: 'p2', name: 'Sample width', unit: 'cm', minValue: null, maxValue: null })
        : notFound();
    await renderAt('/quotation-params/new', manager);

    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Parameter name' }, WAIT),
      'Sample width',
    );
    await userEvent.type(screen.getByRole('textbox', { name: 'Unit' }), 'cm');
    expect(
      await screen.findByRole('combobox', { name: 'Input mode' }, WAIT),
    ).toHaveTextContent('Manual input');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => {
      const post = calls('POST').find((call) => call.path === 'quotation-params');
      expect(post?.json).toEqual({
        name: 'Sample width',
        unit: 'cm',
        inputMode: 'manual',
      });
    }, WAIT);
  });

  it('edits from the list row without a detail GET and clears bounds to null', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'quotation-params') return page(param());
      if (call.method === 'PATCH' && call.path === 'quotation-params/p1')
        return param({ minValue: null, maxValue: null });
      return notFound();
    };
    await renderAt('/quotation-params/p1/edit', manager);

    const name = await screen.findByRole('textbox', { name: 'Parameter name' }, WAIT);
    expect(name).toHaveValue('Sample thickness');
    const dialog = name.closest<HTMLElement>('[role="dialog"]')!;
    const min = within(dialog).getByRole('spinbutton', { name: 'Minimum' });
    const max = within(dialog).getByRole('spinbutton', { name: 'Maximum' });
    expect(min).toHaveValue(1.5);
    expect(max).toHaveValue(2.25);
    await userEvent.clear(min);
    await userEvent.clear(max);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      const patch = calls('PATCH').find(
        (call) => call.path === 'quotation-params/p1',
      );
      expect(patch?.json).toMatchObject({
        name: 'Sample thickness',
        unit: 'mm',
        inputMode: 'manual',
        minValue: null,
        maxValue: null,
      });
    }, WAIT);
    expect(
      calls('GET').some((call) => call.path === 'quotation-params/p1'),
    ).toBe(false);
  });
});

describe('报价公式页', () => {
  it('lists the item summary and hides write entries from readers', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'quotation-formulas')
        return page(formula());
      return notFound();
    };
    await renderAt('/quotation-formulas', viewer);
    expect(await screen.findByText('Sample unit price', {}, WAIT)).toBeInTheDocument();
    expect(screen.getByText('ITEM-1')).toBeInTheDocument();
    expect(screen.getByText('10x20')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: copy.quotationFormulas.actions.new }),
    ).not.toBeInTheDocument();
  });

  it('creates a formula with the expression stored as text and shows the read-only preview', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'items/options')
        return page();
      if (call.method === 'POST' && call.path === 'quotation-formulas')
        return formula({ id: 'f2', name: 'Sample total' });
      return notFound();
    };
    await renderAt('/quotation-formulas/new', manager);

    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Formula name' }, WAIT),
      'Sample total',
    );
    await userEvent.type(screen.getByRole('textbox', { name: 'Result' }), 'total');
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Decimal places' }),
      '2',
    );
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Formula' }),
      'qty * price',
    );
    await waitFor(
      () => expect(screen.getByTestId('formula-preview')).toHaveTextContent('qty * price'),
      WAIT,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => {
      const post = calls('POST').find(
        (call) => call.path === 'quotation-formulas',
      );
      expect(post?.json).toMatchObject({
        name: 'Sample total',
        resultCode: 'total',
        decimalPlaces: '2',
        expression: 'qty * price',
        remark: null,
        fileIds: [],
      });
      expect(post?.json).not.toHaveProperty('itemId');
    }, WAIT);
  });

  it('edits from the list row: attachments and stored preview come back, PATCH keeps fileIds', async () => {
    answer = (call) => {
      if (call.method === 'GET' && call.path === 'quotation-formulas')
        return page(formula());
      if (call.method === 'GET' && call.path === 'items/options')
        return page();
      if (call.method === 'PATCH' && call.path === 'quotation-formulas/f1')
        return formula();
      return notFound();
    };
    await renderAt('/quotation-formulas/f1/edit', manager);

    const name = await screen.findByRole('textbox', { name: 'Formula name' }, WAIT);
    expect(name).toHaveValue('Sample unit price');
    const dialog = name.closest<HTMLElement>('[role="dialog"]')!;
    expect(screen.getByTestId('formula-preview')).toHaveTextContent('qty * price');
    expect(within(dialog).getByText('sample.pdf')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      const patch = calls('PATCH').find(
        (call) => call.path === 'quotation-formulas/f1',
      );
      expect(patch?.json).toMatchObject({
        name: 'Sample unit price',
        itemId: 'i1',
        resultCode: 'unit_price',
        decimalPlaces: '2',
        expression: 'qty * price',
        remark: 'Sample remark',
        fileIds: ['file-1'],
      });
    }, WAIT);
    expect(
      calls('GET').some((call) => call.path === 'quotation-formulas/f1'),
    ).toBe(false);
  });
});
