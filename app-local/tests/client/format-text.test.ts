import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { formatCorrectionTime } from '../../client/components/erp/correction-shared.js';
import { APP_TIME_ZONE } from '../../client/config/app.js';
import {
  dateText,
  dateTimeText,
  dayText,
  hoursText,
  moneyText,
  percentText,
  qtyText,
} from '../../client/lib/format.js';
import { formatTime as approvalFormatTime } from '../../client/pages/approvals/model.js';
import { formatTime as qualityFormatTime } from '../../client/pages/quality/format.js';
import { formatDateTime } from '../../client/pages/stock/format.js';

/**
 * 上海 2026-12-01 02:08，UTC 2026-11-30 18:08。
 * 测试进程改成 UTC，才能把「固定时区」和「跟着浏览器本地时区走」区分开。
 */
const CROSS_MIDNIGHT = '2026-11-30T18:08:00.000Z';
const originalTz = process.env.TZ;

beforeAll(() => {
  process.env.TZ = 'UTC';
});

afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

describe('shared display formats', () => {
  it('reads the fixed time zone from app config', () => {
    expect(APP_TIME_ZONE).toBe('Asia/Shanghai');
  });

  it('keeps the year and the configured time zone in compact date text', () => {
    const text = dateText(CROSS_MIDNIGHT, 'sv-SE');
    expect(text).toContain('2026-12-01');
    expect(text).not.toContain('2026-11-30');
    expect(dateText('not-a-date', 'sv-SE')).toBe('not-a-date');
  });

  it('keeps the year and the configured time zone in full date-time text', () => {
    const text = dateTimeText(CROSS_MIDNIGHT, 'en-US');
    expect(text).toContain('2026');
    expect(text).toContain('Dec 1');
    expect(text).not.toContain('Nov 30');
    expect(dateTimeText(null, 'en-US')).toBe('-');
  });

  it('formats day values in the configured time zone', () => {
    expect(dayText(CROSS_MIDNIGHT)).toBe('2026-12-01');
  });

  it('exposes number formatters without changing page call sites', () => {
    expect(moneyText(12.5, 'en-US')).toBe('12.50');
    expect(qtyText(1.23456, 'en-US')).toBe('1.2346');
    expect(hoursText(2, 'en-US')).toBe('2.00');
    expect(percentText(0.125, 'en-US')).toBe('12.5%');
  });

  it('stops dropping the year in the quality and approval list times', () => {
    expect(qualityFormatTime(CROSS_MIDNIGHT, 'sv-SE')).toContain('2026');
    expect(approvalFormatTime(CROSS_MIDNIGHT, 'sv-SE')).toContain('2026');
    expect(approvalFormatTime(null, 'sv-SE')).toBe('-');
  });

  it('uses the fixed time zone for business document times', () => {
    expect(formatDateTime(CROSS_MIDNIGHT, 'en-US')).toContain('Dec 1, 2026');
    expect(formatCorrectionTime(CROSS_MIDNIGHT, 'sv-SE')).toContain('2026-12-01');
  });
});
