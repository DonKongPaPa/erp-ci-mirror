import { describe, expect, it } from 'vitest';

import { parseNumber } from '../../client/lib/number-parse.js';

describe('shared number parsing primitive', () => {
  it('parses plain and padded decimals, including the lower bound', () => {
    expect(parseNumber('10')).toBe(10);
    expect(parseNumber(' 2.5 ')).toBe(2.5);
    expect(parseNumber('0.0001', { min: 0, decimals: 4 })).toBe(0.0001);
    expect(parseNumber('0', { min: 0 })).toBe(0);
    expect(parseNumber('-2', { min: -5 })).toBe(-2);
  });

  it('rejects negatives, excess decimals and junk instead of rounding silently', () => {
    expect(parseNumber('-1', { min: 0 })).toBeUndefined();
    expect(parseNumber('-0.01', { min: 0, decimals: 2 })).toBeUndefined();
    // 服务端 roundAmount(x, 2) !== x 是拒绝，不是取整；原语也不能替用户改成 1.23。
    expect(parseNumber('1.234', { decimals: 2 })).toBeUndefined();
    expect(parseNumber('1.2345', { decimals: 4 })).toBe(1.2345);
    expect(parseNumber('1.23456', { decimals: 4 })).toBeUndefined();
    for (const text of [
      '',
      '   ',
      '\t',
      'abc',
      '1.',
      '1,000',
      '1e3',
      '+3',
      'NaN',
      'Infinity',
    ]) {
      expect(parseNumber(text), `「${text}」不是合法数字`).toBeUndefined();
    }
  });

  it('treats both ends of the range as inclusive', () => {
    const limits = { min: 0, max: 100, decimals: 2 };
    expect(parseNumber('0', limits)).toBe(0);
    expect(parseNumber('100', limits)).toBe(100);
    expect(parseNumber('100.01', limits)).toBeUndefined();
    expect(parseNumber('-0.01', limits)).toBeUndefined();
    expect(parseNumber('13.12', limits)).toBe(13.12);
    expect(parseNumber('13.123', limits)).toBeUndefined();
  });

  it('leaves limits optional when the caller does not need them', () => {
    expect(parseNumber('-1')).toBe(-1);
    expect(parseNumber('0.00001')).toBe(0.00001);
    expect(parseNumber(' 7 ')).toBe(7);
    expect(parseNumber(' ')).toBeUndefined();
  });
});
