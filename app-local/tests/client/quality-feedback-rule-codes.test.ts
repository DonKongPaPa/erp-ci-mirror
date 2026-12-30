import { ApiClientError } from '@nocobase/app-client';
import { describe, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.ts';
import zhCN from '../../client/locales/zh-CN.ts';
import {
  feedbackErrorText,
  FEEDBACK_RULE_REASONS,
} from '../../client/pages/feedbacks/reasons.ts';
import {
  QUALITY_TICKET_RULE_REASONS,
  ticketErrorText,
} from '../../client/pages/quality/ticket-errors.ts';

/**
 * 服务端 `routes/quality.ts` 与相关 lifecycles 抛出的两组原因码。
 * 这里是权威清单：源码里的清单必须与它一字不差；每个码在两种语言里都要有
 * 非通用、非空、不含原码的词条。写法照 `work-reports/errors.ts` 的逐码映射。
 */
const TICKET_CODES = [
  'INVALID_TRANSITION',
  'ASSIGNED_TO_OTHER',
  'DEPARTMENT_OUT_OF_SCOPE',
  'DEPARTMENT_DISABLED',
  'ASSIGNEE_NOT_DEPARTMENT_MEMBER',
  'TICKET_CLOSED',
  'SCREENING_ALREADY_DISPATCHED',
  'USE_REASSIGN',
  'ROUTING_RULE_MISSING',
  'AUTHORIZATION_DENIED',
  'READ_FORBIDDEN',
  'WRITE_FORBIDDEN',
  // 审查 #11 点名的缺口：统计端点在 2541-2560 抛这个码，原先没收录。
  'INVALID_DATE_RANGE',
  'TICKET_NOT_FOUND',
  'DUPLICATE_CATEGORY',
  'DEPARTMENT_NOT_FOUND',
  'INVALID_REQUEST_ID',
  'PRINCIPAL_REQUIRED',
  'SCREENING_NOT_FOUND',
  'SCREENING_DRAFT_INCOMPLETE',
  'SCREENING_REVIEW_CONFLICT',
  'TICKET_NOT_WRITTEN',
  'TICKET_NOT_READABLE',
  'TICKET_VERSION_CONFLICT',
  // 工单流转由 lifecycle 运行时抛出的同版本冲突（关闭连点实测 409）。
  'CONFLICT',
  'REVIEW_NOT_WRITTEN',
] as const;

const FEEDBACK_CODES = [
  'CUSTOMER_REQUIRED',
  'TOO_MANY_ATTACHMENTS',
  'OPERATION_KEY_REQUIRED',
  'OPERATION_CONFLICT',
  'FEEDBACK_CONFLICT',
  'EMPTY_UPDATE',
  'ATTACHMENT_NOT_AVAILABLE',
  'ATTACHMENT_NOT_FOUND',
  'FEEDBACK_NOT_OPEN',
  'FEEDBACK_DISPATCHED',
  'FEEDBACK_ALREADY_RECORDED',
  'FEEDBACK_NOT_FOUND',
  'FILE_TOO_LARGE',
  'FILE_TYPE_NOT_ALLOWED',
  'ATTACHMENT_QUOTA_EXCEEDED',
  'UPLOAD_BUSY',
  'ATTACHMENT_TYPE_MISMATCH',
  'FILE_REQUIRED',
  'INVALID_MULTIPART',
  'UNSUPPORTED_MEDIA_TYPE',
  'PRINCIPAL_REQUIRED',
  'AUTHORIZATION_DENIED',
  'READ_FORBIDDEN',
  'WRITE_FORBIDDEN',
] as const;

type Translate = (key: string, values?: Record<string, unknown>) => string;

/** 照 locale 的真实结构取词条；插值与 t() 一致，取不到就抛，不放宽断言。 */
function translateOf(locale: Record<string, unknown>): Translate {
  return (key, values) => {
    const text = key.split('.').reduce<unknown>(
      (node, part) => (node as Record<string, unknown>)?.[part],
      locale,
    );
    if (typeof text !== 'string' || text === '')
      throw new Error(`词条缺失或为空：${key}`);
    return Object.entries(values ?? {}).reduce(
      (line, [name, value]) => line.replaceAll(`{{${name}}}`, String(value)),
      text,
    );
  };
}

/** 服务端错误带英文原文时，映射函数必须翻译掉它。 */
function errorFor(code: string, status = 400): ApiClientError {
  const message = `Quality rule violated: ${code}`;
  return new ApiClientError(message, {
    status,
    reason: code,
    payload: { error: { reason: code, message } },
  });
}

const locales = [
  ['zh-CN', zhCN as Record<string, unknown>],
  ['en-US', enUS as Record<string, unknown>],
] as const;

describe('质量工单与反馈规则码守门', () => {
  it('守门本身读到足够多的码，不是空跑', () => {
    expect(TICKET_CODES.length).toBeGreaterThan(10);
    expect(FEEDBACK_CODES.length).toBeGreaterThan(10);
  });

  it('源码里的清单与服务端两组规则码逐条一致', () => {
    expect([...QUALITY_TICKET_RULE_REASONS].sort()).toEqual(
      [...TICKET_CODES].sort(),
    );
    expect([...FEEDBACK_RULE_REASONS].sort()).toEqual(
      [...FEEDBACK_CODES].sort(),
    );
  });

  for (const [name, locale] of locales) {
    it(`质量工单每个码在 ${name} 都有非空、非通用、不含原码的词条`, () => {
      const t = translateOf(locale);
      for (const code of TICKET_CODES) {
        const text = ticketErrorText(errorFor(code), t);
        expect(text, `${name} ${code}`).not.toBe(
          (locale.quality as Record<string, Record<string, string>>).ticketErrors
            .generic,
        );
        expect(text, `${name} ${code}`).not.toContain(code);
        expect(text.toLowerCase(), `${name} ${code}`).not.toContain(
          'rule violated',
        );
      }
    });

    it(`反馈单每个码在 ${name} 都有非空、非通用、不含原码的词条`, () => {
      const t = translateOf(locale);
      for (const code of FEEDBACK_CODES) {
        // 500 不在 STATUS_MESSAGES 里：没映射就必然落到通用提示，断言才有效。
        const text = feedbackErrorText(errorFor(code, 500), t);
        expect(text, `${name} ${code}`).not.toBe(
          (locale.feedbacks as Record<string, Record<string, string>>).errors
            .generic,
        );
        expect(text, `${name} ${code}`).not.toContain(code);
        expect(text.toLowerCase(), `${name} ${code}`).not.toContain(
          'rule violated',
        );
      }
    });
  }

  for (const [name, locale] of locales) {
    const genericText = (
      locale.quality as Record<string, Record<string, string>>
    ).ticketErrors.generic;

    it(`${name} 未知工单码只说通用提示，原码不上面`, () => {
      const t = translateOf(locale);
      const spy = spyConsoleError();
      try {
        const text = ticketErrorText(errorFor('FUTURE_CODE'), t);
        expect(text).toBe(genericText);
        expect(text).not.toContain('FUTURE_CODE');
        expect(spy).toHaveBeenCalledWith(
          expect.stringContaining('FUTURE_CODE'),
        );
      } finally {
        spy.mockRestore();
      }
    });
  }

  it('反馈单未知码只说通用提示，原码不上面', () => {
    const t = translateOf(zhCN as Record<string, unknown>);
    const spy = spyConsoleError();
    try {
      const text = feedbackErrorText(errorFor('FUTURE_CODE', 500), t);
      expect(text).toBe(
        (zhCN.feedbacks as Record<string, Record<string, string>>).errors
          .generic,
      );
      expect(text).not.toContain('FUTURE_CODE');
      expect(spy).toHaveBeenCalledWith(expect.stringContaining('FUTURE_CODE'));
    } finally {
      spy.mockRestore();
    }
  });
});

function spyConsoleError() {
  return vi.spyOn(console, 'error').mockImplementation(() => {});
}
