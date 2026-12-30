import { ApiClientError } from '@nocobase/app-client';
import { describe, expect, it } from 'vitest';

import type { Translate } from '#components/erp/messages';
import {
  toOrder,
  type OrderResponse,
} from '../../client/pages/orders/client.js';
import { PURCHASE, SALES } from '../../client/pages/orders/kinds.js';
import {
  dayEnd,
  dayStart,
  emptyOrderForm,
  hasPriceWithoutTaxRate,
  orderFieldErrors,
  orderFormOf,
  orderInputOf,
  orderTotal,
  parseDate,
  parseDecimal,
  receiptFieldErrors,
  receiptInputOf,
  receiptFormOf,
  validateOrderDraft,
  validateOrderForSubmit,
  validateReceipt,
  withDefaultTaxRate,
  type LineDraft,
} from '../../client/pages/orders/model.js';

/** 只看键：提示文字本身在语言包里，由页面测试覆盖。 */
const t = ((key: string) => key) as Translate;
type Errors = Record<string, string | undefined>;
const keys = (errors: Errors): string[] =>
  Object.keys(errors).filter((key) => errors[key]);
const line = (patch: Partial<LineDraft>): LineDraft => ({
  key: 'k',
  itemId: 'i1',
  qty: '10',
  price: '2.5',
  deliveryDate: '',
  taxRate: '',
  taxExcludedPrice: '',
  note: '',
  unitRelation: '',
  baseQty: '',
  auxUnit: '',
  ...patch,
});

describe('order pages: the model behind the forms', () => {
  it('reads a day written as YYYY-MM-DD and refuses anything that is not a real day', () => {
    expect(parseDate('2026-11-27')).toEqual({
      year: 2026,
      month: 11,
      day: 27,
    });
    expect(parseDate(' 2026-11-27 ')).toEqual(parseDate('2026-11-27'));
    for (const text of [
      '',
      '2026-2-3',
      '2026/11/27',
      '2026-13-01',
      '2026-02-30',
      'abcd-ef-gh',
    ]) {
      expect(parseDate(text), `「${text}」不是合规的日期`).toBeUndefined();
    }

    // 端点按带时区的 ISO 时间串筛创建时间：从这一天零点到最后一毫秒。
    const day = { year: 2026, month: 11, day: 27 };
    expect(dayStart(day)).toBe(new Date(2026, 10, 27).toISOString());
    expect(new Date(dayEnd(day)).getTime()).toBe(
      new Date(2026, 10, 28).getTime() - 1,
    );
  });

  it('accepts quantities and prices with at most four decimals and nothing else', () => {
    expect(parseDecimal('10')).toBe(10);
    expect(parseDecimal(' 2.5 ')).toBe(2.5);
    expect(parseDecimal('0.0001')).toBe(0.0001);
    for (const text of ['', '-1', '1,000', '1e3', '1.00001', 'abc', '1.']) {
      expect(parseDecimal(text), `「${text}」不该被当成数量`).toBeUndefined();
    }
  });

  it('adds up amounts to four decimals, and only when every line has a price', () => {
    expect(
      orderTotal([
        { qty: 10, price: 2.5 },
        { qty: 3, price: 0.1 },
      ]),
    ).toBe(25.3);
    expect(
      orderTotal([
        { qty: 10, price: 2.5 },
        { qty: 4, price: null },
      ]),
    ).toBeUndefined();
    expect(orderTotal([])).toBe(0);
  });

  it('validates the order form in two modes: draft only blocks what cannot be stored, submit checks completeness', () => {
    // 草稿：空表单不报往来单位、明细必填（可以存空草稿）。
    expect(keys(validateOrderDraft(emptyOrderForm(), 'Supplier', t))).toEqual([]);
    // 提交：空表单差往来单位与明细；清掉日期才报日期。
    expect(keys(validateOrderForSubmit(emptyOrderForm(), 'Supplier', t))).toEqual([
      'partnerId',
      'lines',
    ]);
    expect(
      keys(
        validateOrderForSubmit(
          { ...emptyOrderForm(), orderDate: '' },
          'Supplier',
          t,
        ),
      ),
    ).toEqual(['partnerId', 'orderDate', 'lines']);
    // 草稿仍挡存不了的：清掉日期报日期，日期格式错也报。
    expect(
      keys(
        validateOrderDraft(
          { ...emptyOrderForm(), orderDate: '' },
          'Supplier',
          t,
        ),
      ),
    ).toEqual(['orderDate']);
    expect(
      keys(
        validateOrderDraft(
          { ...emptyOrderForm(), orderDate: '2026-02-30' },
          'Supplier',
          t,
        ),
      ),
    ).toEqual(['orderDate']);

    const wrong = {
      partnerId: 'p1',
      orderDate: '2026-11-27',
      remark: ' note ',
      lines: [
        line({ key: 'a' }),
        line({ key: 'b', itemId: '' }),
        line({ key: 'c', itemId: 'i2', qty: '0', price: '-1' }),
      ],
    };
    // 草稿：空物料不报必填、数量 0 允许；负单价仍挡。
    expect(keys(validateOrderDraft(wrong, 'Supplier', t))).toEqual([
      'price-c',
    ]);
    // 提交：全量必填照旧。
    expect(keys(validateOrderForSubmit(wrong, 'Supplier', t))).toEqual([
      'item-b',
      'qty-c',
      'price-c',
    ]);
    // 同一个物料出现两行：草稿与提交都标出来。
    const twice = {
      ...wrong,
      lines: [line({ key: 'a' }), line({ key: 'b' })],
    };
    expect(keys(validateOrderDraft(twice, 'Supplier', t))).toEqual([
      'item-a',
      'item-b',
    ]);
    expect(keys(validateOrderForSubmit(twice, 'Supplier', t))).toEqual([
      'item-a',
      'item-b',
    ]);
    expect(
      keys(
        validateOrderForSubmit({ ...wrong, orderDate: '2026-02-30' }, 'Supplier', t),
      ),
    ).toContain('orderDate');
  });

  it('sends the contract shape and leaves the price out when it was not filled in', () => {
    expect(
      orderInputOf({
        ...emptyOrderForm(),
        partnerId: 'p1',
        orderDate: ' 2026-11-27 ',
        remark: ' note ',
        lines: [line({ key: 'a' }), line({ key: 'b', qty: '4', price: '' })],
      }),
    ).toEqual({
      partnerId: 'p1',
      orderDate: '2026-11-27',
      remark: 'note',
      lines: [
        { itemId: 'i1', qty: 10, price: 2.5 },
        { itemId: 'i1', qty: 4 },
      ],
    });
  });

  it('draft input shaping: blank partner omitted on create and null on edit; blank lines dropped; blank qty 0; unparsable numbers omitted', () => {
    const values = {
      ...emptyOrderForm(),
      partnerId: '   ',
      orderDate: '2026-12-23',
      remark: '',
      lines: [
        line({ key: 'blank', itemId: '', qty: '', price: '1' }),
        line({ key: 'n', itemId: 'i1', qty: '', price: '', taxRate: 'x', taxExcludedPrice: 'y' }),
        line({ key: 'bad', itemId: 'i2', qty: '3', price: 'abc' }),
      ],
    };
    const created = orderInputOf(values);
    expect(created).not.toHaveProperty('partnerId');
    expect(created.lines).toEqual([
      { itemId: 'i1', qty: 0 },
      { itemId: 'i2', qty: 3 },
    ]);
    const edited = orderInputOf(values, true);
    expect(edited.partnerId).toBeNull();
    // 有值的伙伴在新建与编辑都照常送 id。
    const named = { ...values, partnerId: ' p1 ' };
    expect(orderInputOf(named).partnerId).toBe('p1');
    expect(orderInputOf(named, true).partnerId).toBe('p1');
  });

  it('maps the two submit rule codes to partnerId and lines', () => {
    const rejection = (reason: string): ApiClientError =>
      new ApiClientError('raw', {
        status: 422,
        reason,
        method: 'POST',
        url: 'x',
      });
    expect(orderFieldErrors(rejection('ORDER_PARTNER_REQUIRED'), [], t)).toEqual({
      partnerId: 'raw',
    });
    expect(orderFieldErrors(rejection('ORDER_LINES_REQUIRED'), [], t)).toEqual({
      lines: 'raw',
    });
  });

  it('RS-SAL-005：单位关系 / 基本单位数量 / 辅助单位进请求体，清空时显式送 null', () => {
    const values = {
      partnerId: 'p1',
      orderDate: '2026-12-04',
      remark: '',
      lines: [
        line({ unitRelation: '1 箱 = 24 个', baseQty: '48', auxUnit: '箱' }),
      ],
    };
    expect(orderInputOf(values).lines[0]).toMatchObject({
      unitRelation: '1 箱 = 24 个',
      baseQty: 48,
      auxUnit: '箱',
    });
    // 老单据没有这三列：不送键，请求形状与加片前一致。
    const plain = orderInputOf({ ...values, lines: [line({})] }).lines[0];
    expect(plain).not.toHaveProperty('unitRelation');
    expect(plain).not.toHaveProperty('baseQty');
    expect(plain).not.toHaveProperty('auxUnit');
    // 编辑过加片字段的表单清空时送 null，端点才会把旧值清掉。
    const cleared = orderInputOf({
      ...values,
      hasAddons: true,
      lines: [line({})],
    }).lines[0];
    expect(cleared).toMatchObject({
      unitRelation: null,
      baseQty: null,
      auxUnit: null,
    });
  });

  it('RS-SAL-005：三列的格式错误落到各自的行字段', () => {
    const errors = validateOrderForSubmit(
      {
        partnerId: 'p1',
        orderDate: '2026-12-04',
        remark: '',
        lines: [
          line({
            unitRelation: 'x'.repeat(33),
            baseQty: '1.00001',
            auxUnit: 'y'.repeat(33),
          }),
        ],
      },
      'Customer',
      t,
    );
    expect(keys(errors)).toEqual(
      expect.arrayContaining(['unitRelation-k', 'baseQty-k', 'auxUnit-k']),
    );
  });

  it('validates the stock-document dialog against what is left on each line', () => {
    const order = toOrder(PURCHASE, {
      id: 'o1',
      orderNo: 'CG-1',
      status: 'ordered',
      orderDate: '2026-11-27',
      remark: '',
      submittedAt: null,
      createdAt: '',
      updatedAt: '',
      supplierId: 'p1',
      lines: [
        {
          id: 'l1',
          itemId: 'i1',
          qty: 10,
          price: null,
          receivedQty: 4,
          remainingQty: 6,
        },
        {
          id: 'l2',
          itemId: 'i2',
          qty: 5,
          price: null,
          receivedQty: 5,
          remainingQty: 0,
        },
      ],
    });
    // 已经生成完的行不列；其余行的本次数量默认就是未到货数量。
    expect(receiptFormOf(order)).toEqual({
      warehouseId: '',
      quantities: { l1: '6' },
    });
    expect(
      keys(
        validateReceipt(
          { warehouseId: '', quantities: { l1: '6' } },
          order,
          'received',
          t,
        ),
      ),
    ).toEqual(['warehouseId']);
    // 超过未到货数量：只说这一处，不再多说一句「至少要有一行大于 0」。
    expect(
      keys(
        validateReceipt(
          { warehouseId: 'w1', quantities: { l1: '7' } },
          order,
          'received',
          t,
        ),
      ),
    ).toEqual(['qty-l1']);
    expect(
      keys(
        validateReceipt(
          { warehouseId: 'w1', quantities: { l1: '0' } },
          order,
          'received',
          t,
        ),
      ),
    ).toEqual(['receipt']);
    expect(
      keys(
        validateReceipt(
          { warehouseId: 'w1', quantities: { l1: 'x' } },
          order,
          'received',
          t,
        ),
      ),
    ).toEqual(['qty-l1', 'receipt']);
    // 留 0 的行不生成。
    expect(
      receiptInputOf({ warehouseId: 'w1', quantities: { l1: '0', l2: '2.5' } }),
    ).toEqual({ warehouseId: 'w1', lines: [{ lineId: 'l2', qty: 2.5 }] });

    // 服务端说超过剩余：那句话标在填得比未到货数量大的那一行下面；找不到就标在第一行。
    const exceeds = new ApiClientError('raw', {
      status: 422,
      reason: 'ORDER_QTY_EXCEEDS_REMAINING',
      method: 'POST',
      url: 'x',
    });
    expect(
      keys(
        receiptFieldErrors(
          exceeds,
          { warehouseId: 'w1', quantities: { l1: '8' } },
          order,
        ),
      ),
    ).toEqual(['qty-l1']);
    expect(
      receiptFieldErrors(
        exceeds,
        { warehouseId: 'w1', quantities: { l1: '6' } },
        order,
      ),
    ).toEqual({ 'qty-l1': 'raw' });
  });

  it('turns both order endpoints into one shape, and an unregistered status into no status', () => {
    const raw: OrderResponse = {
      id: 'o1',
      orderNo: 'CG-1',
      status: 'partially_received',
      orderDate: '2026-11-27',
      remark: '',
      submittedAt: null,
      createdAt: '',
      updatedAt: '',
      supplierId: 'p1',
      supplier: {
        id: 'p1',
        code: 'SU1',
        name: 'Sample Vendor',
        status: 'active',
      },
      lines: [
        {
          id: 'l1',
          itemId: 'i1',
          qty: 10,
          price: null,
          receivedQty: 4,
          remainingQty: 6,
        },
      ],
    };
    const purchase = toOrder(PURCHASE, raw);
    expect(purchase).toMatchObject({
      partnerId: 'p1',
      status: 'partial',
      apiStatus: 'partially_received',
    });
    expect(purchase.partner?.name).toBe('Sample Vendor');
    expect(purchase.lines[0]).toMatchObject({
      doneQty: 4,
      remainingQty: 6,
      price: null,
    });

    const sales = toOrder(SALES, {
      ...raw,
      status: 'partially_shipped',
      customerId: 'c9',
      customer: null,
      lines: [
        {
          id: 'l1',
          itemId: 'i1',
          qty: 10,
          price: 2,
          shippedQty: 1,
          remainingQty: 9,
        },
      ],
    });
    expect(sales).toMatchObject({
      partnerId: 'c9',
      status: 'partial',
      partner: null,
    });
    expect(sales.lines[0]).toMatchObject({ doneQty: 1, price: 2 });

    // 没登记的状态不当作草稿：页面只显示、不给任何操作。列表的行没有明细。
    const unknown = toOrder(PURCHASE, {
      ...raw,
      status: 'something_new',
      lines: undefined,
    });
    expect(unknown.status).toBe('unknown');
    expect(unknown.apiStatus).toBe('something_new');
    expect(unknown.lines).toEqual([]);
  });
});


describe('小修片 A 第 1 条：税率的默认值与缺税率提示', () => {
  it('只给请购转来的采购订单行套用字典默认税率，不改已填的税率', () => {
    const raw: OrderResponse = {
      id: 'o1', orderNo: 'CG-1', status: 'draft', orderDate: '2026-11-27',
      remark: '', submittedAt: null, createdAt: '', updatedAt: '', supplierId: 'p1',
      purchaseRequestId: 'pr-1',
      lines: [{ id: 'l1', itemId: 'i1', qty: 10, price: 60, taxRate: null, receivedQty: 0, remainingQty: 10 }],
    };
    expect(orderFormOf(toOrder(PURCHASE, raw), '13').lines[0]?.taxRate).toBe('13');
    expect(orderFormOf(toOrder(PURCHASE, { ...raw, purchaseRequestId: undefined }), '13').lines[0]?.taxRate).toBe('');
    expect(orderFormOf(toOrder(PURCHASE, raw), '').lines[0]?.taxRate).toBe('');
    const kept = toOrder(PURCHASE, {
      ...raw,
      lines: [{ id: 'l1', itemId: 'i1', qty: 10, price: 60, taxRate: 6, receivedQty: 0, remainingQty: 10 }],
    });
    expect(orderFormOf(kept, '13').lines[0]?.taxRate).toBe('6');
  });

  it('有行填了单价却没填税率才提示；税率 0 是已填，没单价不提示', () => {
    expect(hasPriceWithoutTaxRate([{ price: 60, taxRate: null }])).toBe(true);
    expect(hasPriceWithoutTaxRate([{ price: '60', taxRate: '' }])).toBe(true);
    expect(hasPriceWithoutTaxRate([{ price: 60, taxRate: 0 }])).toBe(false);
    expect(hasPriceWithoutTaxRate([{ price: null, taxRate: null }])).toBe(false);
    expect(hasPriceWithoutTaxRate([{ price: '', taxRate: '' }])).toBe(false);
  });

  it('withDefaultTaxRate 只把空税率补成默认档', () => {
    const lines = [line({ key: 'empty', taxRate: '' }), line({ key: 'kept', taxRate: '6' })];
    const filled = withDefaultTaxRate(lines, '13');
    expect(filled.map((row) => row.taxRate)).toEqual(['13', '6']);
    expect(withDefaultTaxRate(lines, '')).toBe(lines);
  });

  it('清空税率时不发送未税单价，清空未税单价不动税率', () => {
    const values = {
      partnerId: 'p1',
      orderDate: '2026-12-04',
      remark: '',
      hasAddons: true,
      lines: [line({ taxRate: '', taxExcludedPrice: '60' })],
    };
    expect(orderInputOf(values).lines[0]).toMatchObject({
      taxRate: null,
      taxExcludedPrice: null,
    });
    expect(
      orderInputOf({ ...values, hasAddons: false }).lines[0],
    ).not.toHaveProperty('taxExcludedPrice');
    expect(
      orderInputOf({
        ...values,
        lines: [line({ taxRate: '13', taxExcludedPrice: '60' })],
      }).lines[0],
    ).toMatchObject({ taxRate: 13, taxExcludedPrice: 60 });
    expect(
      orderInputOf({
        ...values,
        lines: [line({ taxRate: '13', taxExcludedPrice: '' })],
      }).lines[0],
    ).toMatchObject({ taxRate: 13, taxExcludedPrice: null });
  });
});
