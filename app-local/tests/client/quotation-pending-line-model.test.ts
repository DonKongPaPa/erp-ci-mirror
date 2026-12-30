import { describe, expect, it } from 'vitest';

import type { Translate } from '#components/erp/messages';
import zhCN from '../../client/locales/zh-CN.js';
import type { LineDraft } from '../../client/pages/orders/model.js';
import {
  emptyQuotationForm,
  firstPendingLineRow,
  quotationFormOf,
  quotationInputOf,
  validateQuotationForm,
} from '../../client/pages/quotations/model.js';
import type { Quotation } from '../../client/pages/quotations/client.js';

/**
 * R-135 第一片：报价单明细二选一（物料或品名说明）。
 * 纯逻辑测试：校验提示键、提交体不夹带空物料、回填与待定行定位。
 */
const t = ((key: string) => key) as Translate;
/** 用真中文词条渲染 {{row}}，钉住行号前缀的逐字文案。 */
const zh: Translate = ((key: string, options?: Record<string, unknown>) => {
  const raw = key.split('.').reduce<unknown>(
    (node, part) =>
      node !== null && typeof node === 'object'
        ? (node as Record<string, unknown>)[part]
        : undefined,
    zhCN,
  );
  if (typeof raw !== 'string') return key;
  return raw.replace(/\{\{(\w+)\}\}/gu, (_, name: string) =>
    String(options?.[name] ?? ''));
}) as Translate;
type Errors = Record<string, string | undefined>;
const keys = (errors: Errors): string[] =>
  Object.keys(errors).filter((key) => errors[key]);

const line = (patch: Partial<LineDraft>): LineDraft => ({
  key: 'k',
  itemId: 'i1',
  qty: '10',
  price: '226',
  taxRate: '13',
  deliveryDate: '',
  taxExcludedPrice: '',
  note: '',
  ...patch,
});

const baseForm = {
  ...emptyQuotationForm(),
  quoteDate: '2026-12-21',
  customerId: 'c1',
};

describe('R-135 quotation pending lines: model', () => {
  it('accepts a pending line with a name and no item, and rejects neither/both with distinct errors', () => {
    expect(keys(validateQuotationForm({
      ...baseForm,
      lines: [line({ itemId: '', pendingItemName: '按图定制法兰', qty: '20' })],
    }, t))).toEqual([]);

    const neither = validateQuotationForm({
      ...baseForm,
      lines: [line({ itemId: '', pendingItemName: '' })],
    }, t);
    expect(keys(neither)).toEqual(['item-k']);
    expect(neither['item-k']).toBe('quotations.errors.itemRequired');

    const both = validateQuotationForm({
      ...baseForm,
      lines: [line({ itemId: 'i1', pendingItemName: '同时填了' })],
    }, t);
    expect(keys(both)).toEqual(['item-k']);
    expect(both['item-k']).toBe('quotations.errors.itemConflict');

    const blank = validateQuotationForm({
      ...baseForm,
      lines: [line({ itemId: '', pendingItemName: '   ' })],
    }, t);
    expect(keys(blank)).toEqual(['item-k']);
    expect(blank['item-k']).toBe('quotations.errors.itemRequired');

    const tooLong = validateQuotationForm({
      ...baseForm,
      lines: [line({ itemId: '', pendingItemName: 'x'.repeat(101) })],
    }, t);
    expect(keys(tooLong)).toEqual(['pendingItemName-k']);
    expect(tooLong['pendingItemName-k']).toBe('quotations.errors.pendingItemNameTooLong');
  });

  it('prefixes local line errors with the 1-based row number', () => {
    const missing = validateQuotationForm({
      ...baseForm,
      lines: [
        line({ key: 'a', itemId: 'i1' }),
        line({ key: 'b', itemId: '', pendingItemName: '' }),
      ],
    }, zh);
    expect(missing['item-b']).toBe('第 2 行：请选物料，或填品名说明。');

    const conflict = validateQuotationForm({
      ...baseForm,
      lines: [
        line({ key: 'a', itemId: 'i1' }),
        line({ key: 'b', itemId: 'i2', pendingItemName: '也填了品名' }),
      ],
    }, zh);
    expect(conflict['item-b']).toBe('第 2 行：物料和品名说明只能填一个。');

    const first = validateQuotationForm({
      ...baseForm,
      lines: [line({ key: 'a', itemId: '', pendingItemName: '' })],
    }, zh);
    expect(first['item-a']).toBe('第 1 行：请选物料，或填品名说明。');
  });

  it('does not treat two pending lines as duplicated items, but still flags duplicated items', () => {
    expect(keys(validateQuotationForm({
      ...baseForm,
      lines: [
        line({ key: 'a', itemId: '', pendingItemName: '待定甲' }),
        line({ key: 'b', itemId: '', pendingItemName: '待定甲' }),
      ],
    }, t))).toEqual([]);
    const duplicated = validateQuotationForm({
      ...baseForm,
      lines: [
        line({ key: 'a', itemId: 'i1' }),
        line({ key: 'b', itemId: 'i1' }),
      ],
    }, t);
    expect(keys(duplicated).sort()).toEqual(['item-a', 'item-b']);
  });

  it('sends only the chosen side for each line and never sends an empty itemId', () => {
    const input = quotationInputOf({
      ...baseForm,
      lines: [
        line({ key: 'p', itemId: '', pendingItemName: '  按图定制法兰  ', qty: '20', price: '', deliveryDate: '2026-12-30', taxRate: '' }),
        line({ key: 'i', itemId: 'i1', pendingItemName: '', qty: '10', taxRate: '13' }),
      ],
    });
    expect(input.lines).toEqual([
      {
        pendingItemName: '按图定制法兰',
        qty: 20,
        deliveryDate: '2026-12-30',
      },
      { itemId: 'i1', qty: 10, price: 226, taxRate: 13 },
    ]);
    expect(input.lines[0]).not.toHaveProperty('itemId');
    expect(input.lines[1]).not.toHaveProperty('pendingItemName');
  });

  it('reads a pending line back into the form and locates the first pending row', () => {
    const quotation = {
      id: 'q1',
      docNo: 'QT-1',
      quoteDate: '2026-12-21',
      validUntil: null,
      status: 'draft',
      expired: false,
      warehouse: null,
      customer: null,
      contactName: null,
      contactPhone: null,
      deliveryAddress: null,
      projectCode: null,
      projectLabel: null,
      settlementCode: null,
      settlementLabel: null,
      customerOrderNo: null,
      remark: null,
      handler: null,
      discountAmount: 0,
      totalQty: 30,
      taxIncludedTotal: null,
      taxExcludedTotal: null,
      taxTotal: null,
      payableTotal: null,
      convertedOrderId: null,
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:00:00.000Z',
      files: [],
      filesAsAddon: false,
      lines: [
        {
          id: 'l1',
          quotationId: 'q1',
          itemId: 'i1',
          pendingItemName: null,
          qty: 10,
          price: 10,
          deliveryDate: null,
          taxRate: 13,
          taxExcludedPrice: 10,
          taxExcludedAmount: 100,
          taxAmount: 13,
          taxIncludedAmount: 113,
          note: null,
          item: { id: 'i1', code: 'M1', name: '物料一', spec: null, unitCode: 'PCS' },
        },
        {
          id: 'l2',
          quotationId: 'q1',
          itemId: null,
          pendingItemName: '按图定制法兰',
          qty: 20,
          price: null,
          deliveryDate: '2026-12-30',
          taxRate: null,
          taxExcludedPrice: null,
          taxExcludedAmount: null,
          taxAmount: null,
          taxIncludedAmount: null,
          note: null,
          item: null,
        },
      ],
    } as unknown as Quotation;
    const form = quotationFormOf(quotation);
    expect(form.lines[0]).toMatchObject({ itemId: 'i1', pendingItemName: '' });
    expect(form.lines[1]).toMatchObject({
      itemId: '', pendingItemName: '按图定制法兰', qty: '20', deliveryDate: '2026-12-30',
    });
    expect(firstPendingLineRow(quotation.lines)).toBe(2);
    expect(firstPendingLineRow([quotation.lines[0]!])).toBeUndefined();
    expect(firstPendingLineRow([
      { itemId: '', pendingItemName: '待定' },
    ])).toBe(1);
  });
});
