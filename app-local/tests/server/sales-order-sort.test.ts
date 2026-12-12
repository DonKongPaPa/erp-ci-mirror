// @vitest-environment node
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { expect } from 'vitest';

import { createAppTest } from '../helpers/test-app.js';
import { createItem } from '../helpers/inventory.js';
import {
  createOrder,
  get,
  jsonOf,
  unique,
  write,
  type JsonBody,
  type Row,
} from '../helpers/orders.js';
import { createStandaloneServer } from '../../server/standalone.js';

/**
 * RS-SAL-019 ②：服务端排序。三张金额互不相同、且建单顺序与金额顺序不一致的订单做对照，
 * 让「删掉排序代码」必然变红；跨页用例证明排序发生在取页之前。
 */
const test = createAppTest({
  createServer: createStandaloneServer,
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});

const TIMEOUT = 30_000;
const PATH = '/sales-orders';

const idsOf = (page: JsonBody): string[] =>
  (page.items ?? []).map((row) => String(row.id));
const amountsOf = (page: JsonBody): number[] =>
  (page.items ?? []).map((row) => Number(row.payableTotal));

test('按金额升序、降序与默认顺序各有三个不同金额的对照行，非法值 400', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const mark = unique('SORTSALES');
  const item = await createItem(connection);
  // 建单顺序 30、10、20：默认顺序（创建时间倒序）既不是升序也不是降序。
  const amounts = [30, 10, 20];
  const orders: Row[] = [];
  for (const amount of amounts) {
    orders.push(await createOrder(admin, 'sales', {
      remark: `${mark}-${amount}`,
      lines: [{ itemId: item, qty: amount, price: 1, taxRate: 0 }],
    }));
  }
  const list = async (query: string): Promise<JsonBody> => {
    const response = await admin.fetch(`${PATH}?q=${mark}&pageSize=100&${query}`, get());
    expect(response.status, `列表失败：${await response.clone().text()}`).toBe(200);
    return await jsonOf(response);
  };

  const defaults = await list('');
  expect(defaults.total).toBe(3);
  // 三行金额必须互不相同，否则删掉排序也可能碰巧与默认顺序一致。
  expect([...amountsOf(defaults)].sort((a, b) => a - b)).toEqual([10, 20, 30]);
  const expectedDefault = [...(defaults.items ?? [])]
    .sort((a, b) =>
      String(b.createdAt).localeCompare(String(a.createdAt)) ||
      String(a.id).localeCompare(String(b.id)),
    )
    .map((row) => String(row.id));
  expect(idsOf(defaults)).toEqual(expectedDefault);
  expect(amountsOf(defaults)).not.toEqual([10, 20, 30]);

  const asc = await list('sort=payableTotal&order=asc');
  expect(amountsOf(asc)).toEqual([10, 20, 30]);
  expect(idsOf(asc)).toEqual([orders[1], orders[2], orders[0]].map((order) => String(order.id)));

  const desc = await list('sort=payableTotal&order=desc');
  expect(amountsOf(desc)).toEqual([30, 20, 10]);
  expect(idsOf(desc)).toEqual([...idsOf(asc)].reverse());

  // 枚举之外的列名与方向都必须是 400，不许悄悄忽略。
  expect((await admin.fetch(`${PATH}?q=${mark}&sort=remark&order=asc`, get())).status).toBe(400);
  expect((await admin.fetch(
    `${PATH}?q=${mark}&sort=payableTotal&order=sideways`, get(),
  )).status).toBe(400);
}, TIMEOUT);

test('排序发生在分页之前：六张单跨三页仍按金额全局升序', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const mark = unique('SORTPAGES');
  const item = await createItem(connection);
  // 建单金额从小到大：默认第一页是 60、50，若只排当前页就永远不会回 10、20。
  const amounts = [10, 20, 30, 40, 50, 60];
  const orders: Row[] = [];
  for (const amount of amounts) {
    orders.push(await createOrder(admin, 'sales', {
      remark: `${mark}-${amount}`,
      lines: [{ itemId: item, qty: amount, price: 1, taxRate: 0 }],
    }));
  }
  const idFor = (amount: number): string => String(orders[amounts.indexOf(amount)]!.id);
  const pageOf = async (page: number): Promise<JsonBody> => {
    const response = await admin.fetch(
      `${PATH}?q=${mark}&sort=payableTotal&order=asc&page=${page}&pageSize=2`, get(),
    );
    expect(response.status, `分页失败：${await response.clone().text()}`).toBe(200);
    return await jsonOf(response);
  };

  const first = await pageOf(1);
  expect(first.total).toBe(6);
  expect(amountsOf(first)).toEqual([10, 20]);
  expect(idsOf(first)).toEqual([idFor(10), idFor(20)]);
  expect(amountsOf(await pageOf(2))).toEqual([30, 40]);
  expect(amountsOf(await pageOf(3))).toEqual([50, 60]);
}, TIMEOUT);

test('仓管选单窄读链不因继承排序参数而改变顺序', async ({
  testApp, connection,
}) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const mark = unique('SORTNARROW');
  const item = await createItem(connection);
  const amounts = [30, 10, 20];
  const orders: Row[] = [];
  let customerId: string | undefined;
  let customerName = '';
  for (const amount of amounts) {
    const order = await createOrder(admin, 'sales', {
      ...(customerId === undefined ? {} : { customerId }),
      remark: `${mark}-${amount}`,
      lines: [{ itemId: item, qty: amount, price: 1, taxRate: 0 }],
    });
    if (customerId === undefined) {
      customerId = String(order.customerId);
      customerName = String((order.customer as Row).name);
    }
    orders.push(order);
    expect((await admin.fetch(`${PATH}/${String(order.id)}/submit`, write())).status).toBe(200);
  }
  const byId = new Map(orders.map((order, index) => [String(order.id), amounts[index]!]));
  const ids = async (query: string): Promise<string[]> => {
    // 窄读只按单号与往来单位名搜 q，不搜备注，所以用同一客户的名字取这三张单。
    const response = await admin.fetch(
      `${PATH}/shippable?q=${encodeURIComponent(customerName)}&pageSize=100&${query}`, get(),
    );
    expect(response.status, `窄读失败：${await response.clone().text()}`).toBe(200);
    return idsOf(await jsonOf(response));
  };
  const amountsFor = (ids: string[]): number[] => ids.map((id) => byId.get(id)!);

  const defaults = await ids('');
  expect(defaults).toHaveLength(3);
  expect(amountsFor(defaults)).toEqual([20, 10, 30]);
  // sort/order 传给窄读端点不应重排，也不应变成 400。
  expect(await ids('sort=payableTotal&order=asc')).toEqual(defaults);
}, TIMEOUT);
