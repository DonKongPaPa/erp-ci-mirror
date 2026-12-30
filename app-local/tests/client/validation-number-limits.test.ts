import { describe, expect, it } from 'vitest';

import type { Translate } from '#components/erp/messages';
import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';
import { toOrder, type OrderResponse } from '../../client/pages/orders/client.js';
import { PURCHASE } from '../../client/pages/orders/kinds.js';
import {
  emptyOrderForm,
  validateOrderDraft,
  validateReceipt,
  type LineDraft,
} from '../../client/pages/orders/model.js';
import {
  emptyQuotationForm,
  validateQuotationForm,
} from '../../client/pages/quotations/model.js';
import {
  emptyRequestForm,
  validateRequestForm,
  type LineDraft as RequestLineDraft,
} from '../../client/pages/purchase-requests/model.js';
import {
  emptyForm,
  validate as validateFinance,
} from '../../client/pages/finance/model.js';
import {
  emptyDocForm,
  emptyReconForm,
  validateDoc,
  validateRecon,
} from '../../client/pages/reconciliation/model.js';
import { SALE_INVOICE } from '../../client/pages/reconciliation/kinds.js';

/** 只看键与键对应的词条：文案本身由下面那一条两语测试守着。 */
const t = ((key: string) => key) as Translate;
type Errors = Record<string, string | undefined>;
const keys = (errors: Errors): string[] =>
  Object.keys(errors).filter((key) => errors[key]);

const orderLine = (patch: Partial<LineDraft>): LineDraft => ({
  key: 'k',
  itemId: 'i1',
  qty: '10',
  price: '2.5',
  ...patch,
});

const quotationLine = (patch: Partial<LineDraft>): LineDraft => ({
  key: 'k',
  itemId: 'i1',
  qty: '10',
  price: '226',
  taxRate: '13',
  ...patch,
});

const requestLine = (patch: Partial<RequestLineDraft>): RequestLineDraft => ({
  key: 'k',
  itemId: 'i1',
  qty: '10',
  expectedPrice: '5',
  ...patch,
});

describe('five forms agree with the server on numeric limits', () => {
  it('purchase order: negative or over-decimal prices mark their own line', () => {
    const base = {
      ...emptyOrderForm(),
      partnerId: 'p1',
      orderDate: '2026-11-27',
    };
    const check = (patch: Partial<LineDraft>) =>
      validateOrderDraft({ ...base, lines: [orderLine(patch)] }, 'Supplier', t);
    expect(keys(check({}))).toEqual([]);
    expect(check({ price: '-1' })['price-k']).toBe('orderDocs.errors.priceInvalid');
    expect(keys(check({ price: '1.00001' }))).toEqual(['price-k']);
    expect(check({ taxExcludedPrice: '-3' })['taxExcludedPrice-k']).toBe(
      'orderDocs.errors.priceInvalid',
    );
    expect(keys(check({ taxExcludedPrice: '1.00001' }))).toEqual([
      'taxExcludedPrice-k',
    ]);
    expect(keys(check({ taxRate: '-1' }))).toEqual(['taxRate-k']);
  });

  it('quotation: negative price, negative rate and three-decimal rate stop at the line', () => {
    const base = {
      ...emptyQuotationForm(),
      quoteDate: '2026-11-27',
      customerId: 'c1',
    };
    const check = (patch: Partial<LineDraft>) =>
      validateQuotationForm({ ...base, lines: [quotationLine(patch)] }, t);
    expect(keys(check({}))).toEqual([]);
    expect(check({ price: '-1' })['price-k']).toBe('quotations.errors.priceInvalid');
    expect(keys(check({ price: '1.00001' }))).toEqual(['price-k']);
    expect(check({ taxRate: '-1' })['taxRate-k']).toBe(
      'quotations.errors.taxRateInvalid',
    );
    expect(keys(check({ taxRate: '13.123' }))).toEqual(['taxRate-k']);
    expect(keys(check({ taxRate: '13.12' }))).toEqual([]);
    expect(keys(check({ taxExcludedPrice: '-2' }))).toEqual([
      'taxExcludedPrice-k',
    ]);
  });

  it('purchase request: expected price cannot be negative and has at most two decimals', () => {
    const base = {
      ...emptyRequestForm(),
      departmentId: 'd1',
      requesterUserId: 'u1',
    };
    const check = (patch: Partial<RequestLineDraft>) =>
      validateRequestForm({ ...base, lines: [requestLine(patch)] }, t);
    expect(keys(check({}))).toEqual([]);
    expect(check({ expectedPrice: '-1' })['expectedPrice-k']).toBe(
      'purchaseRequests.errors.priceInvalid',
    );
    expect(keys(check({ expectedPrice: '1.234' }))).toEqual(['expectedPrice-k']);
    expect(keys(check({ expectedPrice: '1.23' }))).toEqual([]);
  });

  it('finance: both bind modes reject negative and three-decimal amounts', () => {
    const base = emptyForm();
    const line = { ...base.lines[0], purchaseOrderId: 'po1', amount: '50' };
    const checkLine = (amount: string) =>
      validateFinance({ ...base, date: '2026-11-27', lines: [{ ...line, amount }] }, t);
    const checkTotal = (amount: string) =>
      validateFinance(
        { ...base, date: '2026-11-27', bindMode: 'none', amount },
        t,
      );
    expect(keys(checkLine('50'))).toEqual([]);
    expect(checkLine('-1')['line.0.amount']).toBe('finance.errors.amountInvalid');
    expect(keys(checkLine('1.234'))).toEqual(['line.0.amount']);
    expect(keys(checkLine('1.23'))).toEqual([]);
    expect(keys(checkTotal('500'))).toEqual([]);
    expect(checkTotal('-1').amount).toBe('finance.errors.amountInvalid');
    expect(keys(checkTotal('1.234'))).toEqual(['amount']);
  });

  it('reconciliation: line amount and period amount follow the same two-decimal rule', () => {
    const base = { ...emptyDocForm(), typeCode: 'IT-01' };
    const line = { ...base.lines[0], salesOrderId: 's1', amount: '100' };
    const checkLine = (amount: string) =>
      validateDoc({ ...base, date: '2026-11-27', lines: [{ ...line, amount }] }, t);
    expect(keys(checkLine('100'))).toEqual([]);
    expect(checkLine('-1')['line.0.amount']).toBe(
      'reconciliation.errors.amountInvalid',
    );
    expect(keys(checkLine('1.234'))).toEqual(['line.0.amount']);
    expect(keys(checkLine('1.23'))).toEqual([]);
    expect(checkLine('100').typeCode).toBeUndefined();
    expect(
      validateDoc({ ...base, typeCode: '', date: '2026-11-27', lines: [line] }, t).typeCode,
    ).toBe('reconciliation.errors.incomeTypeRequired');
    expect(
      keys(
        validateDoc(
          { ...base, typeCode: '', date: '2026-11-27', lines: [line] }, t, SALE_INVOICE,
        ),
      ),
      '销售开票的发票类型仍是选填，不因空值报错',
    ).toEqual([]);

    const recon = emptyReconForm();
    const checkPeriod = (periodAmount: string) =>
      validateRecon(
        {
          ...recon,
          reconDate: '2026-11-27',
          partnerId: 'p1',
          sourceIds: ['s1'],
          periodAmount,
        },
        t,
      );
    expect(keys(checkPeriod('500'))).toEqual([]);
    expect(checkPeriod('-1').periodAmount).toBe('reconciliation.errors.amountInvalid');
    expect(keys(checkPeriod('1.234'))).toEqual(['periodAmount']);
    const checkSettled = (settledAmount: string) =>
      validateRecon(
        {
          ...recon,
          reconDate: '2026-11-27',
          partnerId: 'p1',
          sourceIds: ['s1'],
          periodAmount: '500',
          settledAmounts: { s1: settledAmount },
        },
        t,
      );
    expect(keys(checkSettled('0'))).toEqual([]);
    expect(keys(checkSettled('1.23'))).toEqual([]);
    expect(checkSettled('-1')['settled-s1']).toBe('reconciliation.errors.settledAmountInvalid');
    expect(keys(checkSettled('1.234'))).toEqual(['settled-s1']);
  });
});

describe('receipt quantity errors land on the line', () => {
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
        receivedQty: 2,
        remainingQty: 3,
      },
    ],
  } as OrderResponse);

  const check = (quantities: Record<string, string>) =>
    validateReceipt({ warehouseId: 'w1', quantities }, order, 'received', t);

  it('a negative quantity marks that line and not the other one', () => {
    const errors = check({ l1: '-2', l2: '3' });
    expect(errors['qty-l1']).toBe('orderDocs.errors.receiptInvalid');
    expect(errors['qty-l2']).toBeUndefined();
    expect(errors.receipt).toBeUndefined();
  });

  it('a valid quantity on every line passes', () => {
    expect(keys(check({ l1: '6', l2: '3' }))).toEqual([]);
  });

  it('only an entirely blank form asks for at least one line', () => {
    const errors = check({ l1: '', l2: '' });
    expect(errors.receipt).toBe('orderDocs.errors.receiptRequired');
    expect(errors['qty-l1']).toBeUndefined();
    expect(errors['qty-l2']).toBeUndefined();
  });
});

describe('both locales carry the messages these fields show', () => {
  const resolve = (locale: unknown, path: string): string | undefined => {
    const found = path.split('.').reduce<unknown>(
      (value, part) =>
        value !== null && typeof value === 'object'
          ? (value as Record<string, unknown>)[part]
          : undefined,
      locale,
    );
    return typeof found === 'string' ? found : undefined;
  };

  it('has a non-empty string for every touched rule in zh-CN and en-US', () => {
    for (const path of [
      'orderDocs.errors.priceInvalid',
      'orderDocs.errors.receiptInvalid',
      'orderDocs.errors.receiptRequired',
      'orderDocs.errors.taxRateInvalid',
      'quotations.errors.priceInvalid',
      'quotations.errors.taxRateInvalid',
      'purchaseRequests.errors.priceInvalid',
      'finance.errors.amountInvalid',
      'reconciliation.errors.amountInvalid',
    ]) {
      expect(resolve(zhCN, path), `zh-CN 缺少 ${path}`).toBeTruthy();
      expect(resolve(enUS, path), `en-US 缺少 ${path}`).toBeTruthy();
    }
  });
});
