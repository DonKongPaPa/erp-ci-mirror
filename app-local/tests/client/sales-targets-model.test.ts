import { describe, expect, it } from 'vitest';

import {
  allocateEvenly,
  employeeRows,
  emptyTargetForm,
  quarterSum,
  sumMonths,
  targetCreateInputs,
  validateTargetForm,
  type TargetValidationCopy,
} from '../../client/pages/sales-targets/model.js';
import type { SalesTarget } from '../../client/pages/sales-targets/client.js';

const copy: TargetValidationCopy = {
  users: 'users',
  year: 'year',
  annual: 'annual',
  months: 'months',
  month: 'month',
};

const valid = () => ({
  ...emptyTargetForm(2026),
  userIds: ['p1'],
  annual: '1000',
  months: allocateEvenly('1000', 2),
});

describe('RS-SAL-038 平均分配', () => {
  it('splits 1000 over 12 months and puts the 4 cents remainder in December', () => {
    const months = allocateEvenly('1000', 2);
    expect(months).toHaveLength(12);
    expect(months.slice(0, 11)).toEqual(Array.from({ length: 11 }, () => '83.33'));
    expect(months[11]).toBe('83.37');
    expect(sumMonths(months, 2)).toBe('1000.00');
  });

  it('handles a target smaller than one cent per month', () => {
    const months = allocateEvenly('0.05', 2);
    expect(months.slice(0, 11)).toEqual(Array.from({ length: 11 }, () => '0.00'));
    expect(months[11]).toBe('0.05');
  });

  it('keeps four decimal places for quantity targets', () => {
    const months = allocateEvenly('10', 4);
    expect(months.slice(0, 11)).toEqual(Array.from({ length: 11 }, () => '0.8333'));
    expect(months[11]).toBe('0.8337');
    expect(sumMonths(months, 4)).toBe('10.0000');
  });

  it('returns twelve zeros for an empty or non-positive annual target', () => {
    expect(allocateEvenly('', 2)).toEqual(Array.from({ length: 12 }, () => '0.00'));
    expect(allocateEvenly('0', 2)).toEqual(Array.from({ length: 12 }, () => '0.00'));
  });

  it('sums each quarter from its own three months', () => {
    const months = allocateEvenly('1200', 2); // 每月 100.00，无余数
    expect(quarterSum(months, 1, 2)).toBe('300.00');
    expect(quarterSum(months, 2, 2)).toBe('300.00');
  });
});

describe('RS-SAL-037 员工行聚合', () => {
  const target = (
    id: string,
    userId: string,
    period: 'month' | 'quarter',
    periodKey: string,
    targetAmount: number,
    targetQty = 0,
  ): SalesTarget => ({
    id,
    userId,
    period,
    periodKey,
    targetAmount,
    targetQty,
    user: { userId, name: userId.toUpperCase() },
    createdAt: '2026-01-02T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
  });
  const people = new Map([
    ['p1', { departmentName: 'Sales' }],
    ['p2', { departmentName: 'East' }],
  ]);

  it('sums quarters from months and uses a quarter target only when that quarter has no month rows', () => {
    const rows = employeeRows(
      [
        target('a1', 'p1', 'month', '2026-01', 100),
        target('a2', 'p1', 'month', '2026-02', 200),
        // 同季度的季度行不应覆盖三个月的和。
        target('a3', 'p1', 'quarter', '2026-1', 999),
        target('b1', 'p2', 'quarter', '2026-2', 500),
        target('old', 'p1', 'month', '2025-12', 10),
      ],
      '2026',
      'amount',
      people,
    );
    const alice = rows.find((row) => row.userId === 'p1');
    const bob = rows.find((row) => row.userId === 'p2');
    expect(alice).toMatchObject({
      department: 'Sales',
      annual: 300,
      quarters: [300, null, null, null],
      months: [100, 200, null, null, null, null, null, null, null, null, null, null],
    });
    expect(bob).toMatchObject({
      annual: 500,
      quarters: [null, 500, null, null],
    });
  });

  it('reads quantities when the measure is quantity', () => {
    const rows = employeeRows(
      [target('q1', 'p1', 'month', '2026-03', 100, 7)],
      '2026',
      'qty',
      people,
    );
    expect(rows[0]).toMatchObject({
      annual: 7,
      months: [null, null, 7, null, null, null, null, null, null, null, null, null],
    });
  });
});

describe('RS-SAL-038 表单校验与提交形状', () => {
  it('requires assessees, a valid year, a positive annual target and one positive month', () => {
    expect(validateTargetForm({ ...valid(), userIds: [] }, copy).users).toBe('users');
    expect(validateTargetForm({ ...valid(), year: '1999' }, copy).year).toBe('year');
    expect(validateTargetForm({ ...valid(), annual: '0' }, copy).annual).toBe('annual');
    expect(
      validateTargetForm(
        { ...valid(), months: Array.from({ length: 12 }, () => '0.00') },
        copy,
      ).months,
    ).toBe('months');
    expect(validateTargetForm(valid(), copy)).toEqual({});
  });

  it('creates one monthly row per employee per month, on the selected measure only', () => {
    const amount = targetCreateInputs(valid());
    expect(amount).toHaveLength(12);
    expect(amount[0]).toEqual({
      userId: 'p1',
      period: 'month',
      periodKey: '2026-01',
      targetAmount: 83.33,
      targetQty: 0,
    });
    const qty = targetCreateInputs({
      ...valid(),
      userIds: ['p1', 'p2'],
      metric: 'qty',
      months: allocateEvenly('120', 4),
    });
    expect(qty).toHaveLength(24);
    expect(qty[0]).toMatchObject({
      userId: 'p1',
      targetAmount: 0,
      targetQty: 10,
    });
    expect(qty[12]).toMatchObject({ userId: 'p2' });
  });
});
