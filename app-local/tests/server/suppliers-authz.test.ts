// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import {
  get,
  jsonOf,
  makeRoleUser,
  unique,
  write,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * R-015 第三批（RS-PUR-004）供应商附件的授权：上传与整组绑定随 suppliers.create/update，
 * 取内容按 suppliers.view 放行；没有 view 的会话 403；超过 10 个回 422。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const TIMEOUT = 30_000;

const upload = async (session: TestSession, name = 'doc.pdf'): Promise<Row> => {
  const form = new FormData();
  form.append(
    'file',
    new File([Buffer.from('%PDF-1.4\n供应商附件')], name, { type: 'application/pdf' }),
  );
  const uploaded = await session.fetch('/doc-files', {
    method: 'POST', headers: { origin: 'http://localhost' }, body: form,
  });
  if (uploaded.status !== 201) {
    throw new Error(`上传附件失败：${uploaded.status} ${await uploaded.text()}`);
  }
  return await jsonOf(uploaded);
};

test('供应商附件：建/改动作可上传绑定，内容按 suppliers.view 读；无 view 403；超过 10 个 422', async ({
  testApp,
  app,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const grant = (id: string, actions: string[]) => ({
    resource: { type: 'composite', id },
    actions: actions.map((action) => ({ action })),
  });
  const { id: creatorId, session: creator } = await makeRoleUser(
    admin, testApp, 'r015supfile', [
      grant('suppliers', ['view', 'create', 'update']),
    ],
  );
  // 撤掉基线 staff：staff 自带别的单据写动作，留着会让「suppliers.create 才能上传」
  // 失去判别性（删掉 WRITE_CHECKS 的 suppliers 条目，上传照样绿）。
  await app.container.resolve(authorizationToken)
    .permissionSets.revoke(`user:${creatorId}:staff`);

  const file = await upload(creator, 'supplier.pdf');
  const created = await creator.fetch('/suppliers', write({
    name: unique('附件授权供应商'),
    fileIds: [String(file.id)],
  }));
  expect(created.status, `建带附件供应商失败：${await created.clone().text()}`).toBe(201);
  const body = await jsonOf(created);
  expect(body.files).toEqual([{
    id: file.id, name: 'supplier.pdf', contentType: 'application/pdf', size: 24,
    category: null,
  }]);

  // 上传人有 view：内容能读回。
  const readable = await creator.fetch(`/doc-files/${String(file.id)}/content`, get());
  expect(readable.status).toBe(200);
  expect(await readable.text()).toBe('%PDF-1.4\n供应商附件');

  // 只有别的资源读权限（这里给 purchaseOrders.view，撤掉 staff）：取内容 403。
  const { id: outsiderId, session: outsider } = await makeRoleUser(
    admin, testApp, 'r015supnope', [grant('purchaseOrders', ['view'])],
  );
  await app.container.resolve(authorizationToken)
    .permissionSets.revoke(`user:${outsiderId}:staff`);
  expect(
    (await outsider.fetch(`/doc-files/${String(file.id)}/content`, get())).status,
    '没有 suppliers.view 取不到供应商附件内容',
  ).toBe(403);

  // 有 suppliers.view 的会话放行。
  const { session: viewer } = await makeRoleUser(
    admin, testApp, 'r015supview', [grant('suppliers', ['view'])],
  );
  expect((await viewer.fetch(`/doc-files/${String(file.id)}/content`, get())).status).toBe(200);

  // 超过 10 个：整组绑定被拒 422（R-008 护栏沿用）。
  const ids: string[] = [String(file.id)];
  for (let index = 0; index < 10; index += 1) {
    const extra = await upload(creator, `f${index}.pdf`);
    ids.push(String(extra.id));
  }
  const tooMany = await creator.fetch(
    `/suppliers/${String(body.id)}`, write({ fileIds: ids }, 'PATCH'),
  );
  expect(tooMany.status, `超过 10 个应被拒：${await tooMany.clone().text()}`).toBe(422);
  expect((await jsonOf(tooMany)).error?.reason).toBe('SUPPLIER_FILE_INVALID');
}, TIMEOUT);
