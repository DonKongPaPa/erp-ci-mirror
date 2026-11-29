import { ApiClientError } from '@nocobase/app-client';
import { Field, FieldError } from '#components/ui/field';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ReactElement } from 'react';

import type { Translate } from '../../client/components/erp/messages';
import { fieldErrors as financeFieldErrors } from '../../client/pages/finance/model.js';
import { orderFieldErrors } from '../../client/pages/orders/model.js';
import { requestFieldErrors } from '../../client/pages/purchase-requests/model.js';
import { docFieldErrors } from '../../client/pages/reconciliation/model.js';
import enUS from '../../client/locales/en-US.js';

/** 用真实语言包取值：汇总那句话由 erp.errors.lineSummary 给。 */
const t: Translate = (key, options) => {
  const found = key.split('.').reduce<unknown>(
    (value, part) =>
      value !== null && typeof value === 'object'
        ? (value as Record<string, unknown>)[part]
        : undefined,
    enUS,
  );
  if (typeof found !== 'string') return key;
  return options === undefined
    ? found
    : found.replace(/\{\{(\w+)\}\}/gu, (_, name: string) => String(options[name] ?? ''));
};

const MESSAGE = 'Quantity must be positive.';

/** 服务端 422 的错误体：fieldViolations 是位置信息；omitPositions 模拟旧码/拿掉位置信息。 */
function rejection(
  reason: string,
  positions: readonly { line: number; field: string }[],
  omitPositions = false,
): ApiClientError {
  return new ApiClientError('server rejected', {
    status: 422,
    reason,
    payload: {
      error: {
        reason,
        message: 'server rejected',
        localizedMessage: { locale: 'en-US', message: MESSAGE },
        ...(omitPositions
          ? {}
          : {
              fieldViolations: positions.map((position) => ({
                ...position,
                description: 'developer detail',
                reason,
              })),
            }),
      },
    },
    method: 'POST',
    url: '/api/validation-line-errors',
  });
}

/** 把三行格子渲染成真实 DOM：每行的红字来自该行那一格的键。 */
function grid(
  errors: Readonly<Record<string, string | undefined>>,
  keyOf: (row: number) => string,
  label: string,
): ReactElement {
  return (
    <div>
      <table>
        <tbody>
          {[1, 2, 3].map((row) => (
            <tr key={row}>
              <td>{row}</td>
              <td>
                <Field data-invalid={errors[keyOf(row)] ? true : undefined}>
                  <input aria-label={`${label}, line ${row}`} />
                  {errors[keyOf(row)] ? <FieldError>{errors[keyOf(row)]}</FieldError> : null}
                </Field>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {errors.lines ? <p role='status'>{errors.lines}</p> : null}
    </div>
  );
}

function assertRowTwoAndSummary(
  errors: Readonly<Record<string, string | undefined>>,
  keyOf: (row: number) => string,
  label: string,
): void {
  render(grid(errors, keyOf, label));
  const cells = screen.getAllByRole('cell');
  // 三行两列：cell[2] 是第 2 行的序号，cell[3] 是第 2 行的目标格。
  expect(within(cells[2]!).getByText('2')).toBeVisible();
  expect(within(cells[3]!).getByText(MESSAGE)).toBeVisible();
  expect(within(cells[1]!).queryByText(MESSAGE)).not.toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('Rows 2 have problems.');
}

const draftLines: readonly { readonly key: string }[] = [
  { key: 'l1' },
  { key: 'l2' },
  { key: 'l3' },
];

describe('明细行错误落在具体那一行那一格', () => {
  it('订单：第 2 行 qty 的红字在该行，顶部有汇总；旧码仍落明细节', () => {
    const errors = orderFieldErrors(
      rejection('ORDER_LINE_INVALID', [{ line: 2, field: 'qty' }]),
      draftLines,
      t,
    );
    expect(errors['qty-l2']).toBe(MESSAGE);
    assertRowTwoAndSummary(errors, (row) => `qty-${draftLines[row - 1]!.key}`, 'Quantity');

    const old = orderFieldErrors(
      rejection('ORDER_LINE_INVALID', [], true),
      draftLines,
      t,
    );
    expect(Object.keys(old).filter((key) => old[key])).toEqual(['lines']);
    expect(old.lines).toBe(MESSAGE);
  });

  it('请购：第 2 行 qty 的红字在该行，顶部有汇总；旧码仍落明细节', () => {
    const errors = requestFieldErrors(
      rejection('PURCHASE_REQUEST_LINE_INVALID', [{ line: 2, field: 'qty' }]),
      draftLines,
      t,
    );
    expect(errors['qty-l2']).toBe(MESSAGE);
    assertRowTwoAndSummary(errors, (row) => `qty-${draftLines[row - 1]!.key}`, 'Quantity');

    const old = requestFieldErrors(
      rejection('PURCHASE_REQUEST_LINE_INVALID', [], true),
      draftLines,
      t,
    );
    expect(Object.keys(old).filter((key) => old[key])).toEqual(['lines']);
  });

  it('财务：第 2 行 amount 的红字在该行，顶部有汇总；旧码仍落明细节', () => {
    const errors = financeFieldErrors(
      rejection('FINANCE_LINE_INVALID', [{ line: 2, field: 'amount' }]),
      undefined,
      t,
    );
    expect(errors['line.1.amount']).toBe(MESSAGE);
    assertRowTwoAndSummary(errors, (row) => `line.${row - 1}.amount`, 'Amount');

    const old = financeFieldErrors(
      rejection('FINANCE_LINE_INVALID', [], true),
      undefined,
      t,
    );
    expect(Object.keys(old).filter((key) => old[key])).toEqual(['lines']);
  });

  it('对账：第 2 行 amount 的红字在该行，顶部有汇总；旧码仍落明细节', () => {
    const errors = docFieldErrors(
      rejection('FINANCE_LINE_INVALID', [{ line: 2, field: 'amount' }]),
      undefined,
      t,
    );
    expect(errors['line.1.amount']).toBe(MESSAGE);
    assertRowTwoAndSummary(errors, (row) => `line.${row - 1}.amount`, 'Amount');

    const old = docFieldErrors(
      rejection('FINANCE_LINE_INVALID', [], true),
      undefined,
      t,
    );
    expect(Object.keys(old).filter((key) => old[key])).toEqual(['lines']);
  });

  it('多行不合法时逐行落键，顶部汇总列出全部行号', () => {
    const errors = orderFieldErrors(
      rejection('ORDER_LINE_INVALID', [
        { line: 2, field: 'qty' },
        { line: 3, field: 'qty' },
      ]),
      draftLines,
      t,
    );
    expect(errors['qty-l2']).toBe(MESSAGE);
    expect(errors['qty-l3']).toBe(MESSAGE);
    expect(errors.lines).toBe('Rows 2、3 have problems.');
  });
});
