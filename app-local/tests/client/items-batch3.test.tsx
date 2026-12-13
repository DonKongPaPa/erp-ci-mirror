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
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { DocFilesClient } from '../../client/components/erp/doc-files.js';
import enUS from '../../client/locales/en-US.js';
import ItemEditPage from '../../client/pages/items/edit.js';
import ItemsPage from '../../client/pages/items/index.js';
import ItemNewPage from '../../client/pages/items/new.js';

import packageMetadata from '../../package.json' with { type: 'json' };

/**
 * RS-ITM-006 / 011 / 012 / 025 的组件验收：行末四项、表单六图位与描述、
 * 连续新建默认勾选、服务类可选。应用 hook 保持真实，只把 HTTP 换成夹具。
 */
const T = 15_000;
const WAIT = { timeout: T };
const manager: AuthorizationSnapshot = { unrestricted: true, permissions: [] };
const item = {
  id: 'i1',
  code: 'M2611270001',
  name: 'Sample item',
  spec: 'Sample spec',
  itemType: 'material',
  categoryCode: null,
  unitCode: 'KG',
  status: 'active',
  legacyCode: null,
  note: null,
  description: null,
  imageFileIds: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};
const unit = {
  code: 'KG', name: 'Sample kilogram', decimals: 2, status: 'active',
  createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
};
const category = {
  code: 'CAT-1', name: 'Sample category', status: 'active',
  createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
};
const page = (...items: Record<string, unknown>[]) => ({
  items, total: items.length, page: 1, pageSize: 20,
});

let permissions: AuthorizationSnapshot;
let calls: ApiCall[];
/**
 * jsdom 里真实 multipart 走不通（app-testing 的 Request 读不到 jsdom File 的缓冲区），
 * 上传客户端本身已在 doc-files-client 的单测里验过请求形状；这里只验组件接线：
 * 选中的文件交给上传客户端，回包的 id 进请求体。
 */
const getSession = vi.fn(async () => ({ data: null }));

function LocationProbe(): ReactElement {
  const location = useLocation();
  return <span data-testid='location'>{location.pathname + location.search}</span>;
}

/** jsdom 的 file input 没有可写的 FileList：按浏览器选完文件后的形状直接投递。 */
function chooseFile(input: HTMLElement, file: File): void {
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  fireEvent.change(input);
}

async function renderAt(route: string): Promise<void> {
  permissions = manager;
  calls = [];
  await renderWithApp(
    <AuthenticationProvider>
      <LocationProbe />
      <Routes>
        <Route path='/items' element={<ItemsPage />}>
          <Route path='new' element={<ItemNewPage />} />
          <Route path=':itemId/edit' element={<ItemEditPage />} />
        </Route>
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi((call: ApiCall) => {
        calls.push(call);
        if (call.path === 'authorization/permissions') return { data: permissions };
        if (call.path === 'items' && call.method === 'GET') return page(item);
        if (call.path === 'items/i1' && call.method === 'GET') {
          return {
            ...item,
            description: '第一行\n第二行',
            imageFileIds: ['img-1'],
            images: [{ id: 'img-1', name: 'first.png', contentType: 'image/png', size: 3 }],
            files: [{ id: 'att-1', name: 'note.pdf', contentType: 'application/pdf', size: 3 }],
          };
        }
        if (call.path === 'items' && call.method === 'POST') return { ...item, ...call.json };
        if (call.path === 'items/i1' && call.method === 'PATCH')
          return { ...item, ...call.json };
        if (call.path.startsWith('items/') && call.path.endsWith('/copy') && call.method === 'POST')
          return { ...item, id: 'i2', code: 'M2611270002' };
        if (call.path === 'units' && call.method === 'GET') return page(unit);
        if (call.path === 'item-categories' && call.method === 'GET') return page(category);
        return new Response(null, { status: 404 });
      }),
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession });
        app.container.singleton(
          authorizationClientToken,
          (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

let restoreUpload: () => void;
beforeEach(() => {
  getSession.mockClear();
  const spy = vi
    .spyOn(DocFilesClient.prototype, 'upload')
    .mockImplementation(async (file) =>
      file.name === 'photo.png'
        ? { id: 'file-img', name: 'photo.png', contentType: 'image/png', size: 3 }
        : { id: 'file-att', name: 'note.pdf', contentType: 'application/pdf', size: 3 },
    );
  restoreUpload = () => spy.mockRestore();
});
afterEach(() => {
  restoreUpload();
  vi.unstubAllGlobals();
});

it('RS-ITM-006：行末有复制 / 查看库存 / 供应商报价 / 设为服务类 / 设为隐藏，其余旧入口不出现', async () => {
  const user = userEvent.setup();
  await renderAt('/items');
  await screen.findByText('M2611270001', {}, WAIT);
  await user.click(await screen.findByRole('button', { name: 'Actions for Sample item' }, WAIT));
  const menu = await screen.findByRole('menu', {}, WAIT);
  for (const name of ['Copy', 'View stock', 'Supplier quotations (quotation list not available yet)', 'Set as service item', 'Set hidden', 'Print label']) {
    expect(within(menu).getByRole('menuitem', { name })).toBeVisible();
  }
  for (const name of ['Assign sub-account']) {
    expect(within(menu).queryByRole('menuitem', { name })).toBeNull();
  }
  expect(within(menu).getByRole('menuitem', { name: /Supplier quotations/u }))
    .toHaveAttribute('aria-disabled', 'true');
  // 2026-12-13 用户答 R019-06「做（默认）」：设为隐藏可用，点了发 PATCH。
  await user.click(within(menu).getByRole('menuitem', { name: 'Set hidden' }));
  await waitFor(() => {
    expect(calls.some((call) => call.path === 'items/i1' && call.method === 'PATCH' && (call.json as Record<string, unknown> | undefined)?.hidden === true)).toBe(true);
  }, WAIT);

  await user.click(await screen.findByRole('button', { name: 'Actions for Sample item' }, WAIT));
  const again = await screen.findByRole('menu', {}, WAIT);
  await user.click(within(again).getByRole('menuitem', { name: 'Copy' }));
  await waitFor(() => {
    expect(calls.some((call) => call.path === 'items/i1/copy' && call.method === 'POST')).toBe(true);
  }, WAIT);
});

it('RS-ITM-011 / 012 / 025：表单有六图位与描述、默认勾选连续新建、类型可选服务类', async () => {
  const user = userEvent.setup();
  await renderAt('/items/new');
  const dialog = (await screen.findByRole('textbox', { name: 'Name' }, WAIT))
    .closest<HTMLElement>('[role="dialog"]')!;

  expect(within(dialog).getByRole('textbox', { name: 'Product description' })).toBeVisible();
  // 图片位是上传控件，不是 id 输入框。
  for (const index of [1, 2, 3, 4, 5, 6]) {
    expect(within(dialog).getByRole('button', { name: `Upload image ${index}` })).toBeVisible();
    expect(within(dialog).getByTestId(`item-image-input-${index}`)).toBeInstanceOf(HTMLInputElement);
  }
  expect(within(dialog).getByRole('region', { name: 'Attachments' })).toBeVisible();

  const continuous = within(dialog).getByRole('checkbox', { name: 'Keep creating' });
  expect(continuous).toBeChecked();
  const imageInput = within(dialog).getByTestId('item-image-input-1');
  const attachmentInput = within(
    within(dialog).getByRole('region', { name: 'Attachments' }),
  ).getByTestId('attachment-file-input');

  await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Service item');
  await userEvent.type(within(dialog).getByRole('textbox', { name: 'Product description' }), '第一行\n第二行');

  // 上传图片：回包里的 id 自动进表单，页面显示缩略图与删除按钮，不显示 id。
  // 上传控件是隐藏的 file input：按浏览器选完文件后的形状投递 change。
  chooseFile(
    imageInput,
    new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'photo.png', { type: 'image/png' }),
  );
  expect(await within(dialog).findByAltText('photo.png', {}, WAIT)).toBeVisible();
  expect(within(dialog).getByRole('button', { name: 'Remove photo.png' })).toBeVisible();
  expect(within(dialog).queryByText('file-img')).toBeNull();

  // 描述旁的附件走同一个上传端点，上传后显示文件名与删除按钮。
  chooseFile(
    attachmentInput,
    new File(['pdf'], 'note.pdf', { type: 'application/pdf' }),
  );
  expect(await within(dialog).findByText('note.pdf', {}, WAIT)).toBeVisible();
  expect(within(dialog).getByRole('button', { name: 'Remove note.pdf' })).toBeVisible();
  expect(within(dialog).queryByText('file-att')).toBeNull();

  await user.click(within(dialog).getByRole('combobox', { name: 'Base unit' }));
  await user.click(await screen.findByRole('option', { name: 'Sample kilogram (KG)' }, WAIT));
  await user.click(within(dialog).getByRole('combobox', { name: 'Category' }));
  await user.click(await screen.findByRole('option', { name: 'Sample category (CAT-1)' }, WAIT));
  await user.click(within(dialog).getByRole('combobox', { name: 'Type' }));
  await user.click(await screen.findByRole('option', { name: 'Service' }, WAIT));
  await user.click(within(dialog).getByRole('button', { name: enUS.erp.actions.create }));

  await waitFor(() => {
    const create = calls.find((call) => call.path === 'items' && call.method === 'POST');
    expect(create?.json).toMatchObject({
      name: 'Service item',
      itemType: 'service',
      description: '第一行\n第二行',
      imageFileIds: ['file-img'],
      fileIds: ['file-att'],
    });
  }, WAIT);
  // 连续新建：对话框还开着，名字清空，单位 / 类目 / 类型保留（不是只清空）。
  await waitFor(() => {
    expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveValue('');
  }, WAIT);
  expect(screen.getByRole('dialog')).toBeVisible();
  expect(within(dialog).getByRole('combobox', { name: 'Base unit' })).toHaveTextContent('Sample kilogram (KG)');
  expect(within(dialog).getByRole('combobox', { name: 'Category' })).toHaveTextContent('Sample category (CAT-1)');
  expect(within(dialog).getByRole('combobox', { name: 'Type' })).toHaveTextContent('Service');
});

it('RS-ITM-011：编辑时图片位与附件显示缩略图 / 文件名和删除按钮，不显示文件 id', async () => {
  await renderAt('/items/i1/edit');
  const dialog = (await screen.findByRole('textbox', { name: 'Name' }, WAIT))
    .closest<HTMLElement>('[role="dialog"]')!;

  expect(await within(dialog).findByAltText('first.png', {}, WAIT)).toBeVisible();
  expect(within(dialog).getByRole('button', { name: 'Remove first.png' })).toBeVisible();
  expect(within(dialog).getByText('note.pdf')).toBeVisible();
  expect(within(dialog).getByRole('button', { name: 'Remove note.pdf' })).toBeVisible();
  // 文件 id 是内部值：不得作为文字出现在表单里。
  expect(within(dialog).queryByText('img-1')).toBeNull();
  expect(within(dialog).queryByText('att-1')).toBeNull();
});
