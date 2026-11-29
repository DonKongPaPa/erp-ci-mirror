/**
 * 规则码清单登记处 —— 新增规则码清单要挂到这里。
 *
 * 往 `ruleCodeLists` 加一行，守门测试就会逐条检查这张清单里每个码在 zh-CN 与 en-US
 * 都有非空、非原码、非英文回落的词条。词条键一律由清单自己的取词条函数给出
 * （workReportErrorText / ticketErrorText / feedbackErrorText / ruleText），
 * 这里不另造前缀，避免清单改了键而守门还在查旧键。
 */
import fs from 'node:fs';
import path from 'node:path';

import { ApiClientError } from '@nocobase/app-client';

import type { Translate } from '../../client/components/erp/messages.js';
import { feedbackErrorText } from '../../client/pages/feedbacks/reasons.js';
import { ticketErrorText } from '../../client/pages/quality/ticket-errors.js';
import {
  ruleText,
  SHORTAGE_RULES,
} from '../../client/pages/material-shortages/rules.js';
import { workReportErrorText } from '../../client/pages/work-reports/errors.js';
import { WORK_REPORT_RULE_REASONS } from '../../client/pages/work-reports/page-id.js';

const clientDirectory = path.resolve(import.meta.dirname, '../../client');

/** 一张被守门扫的规则码清单。 */
export interface RuleCodeList {
  readonly name: string;
  readonly codes: readonly string[];
  /** 用清单自己的取词条函数拿到 t() 的键。 */
  keyOf(code: string): string;
}

function reasonError(reason: string): ApiClientError {
  return new ApiClientError('Rule violated', {
    status: 422,
    reason,
    payload: { error: { reason, message: 'Rule violated' } },
    method: 'POST',
    url: '/api/rule-code-guard',
  });
}

/** 调清单自己的取词条函数，从它传给 t() 的第一个参数取键。 */
function capturedKey(
  text: (error: unknown, t: Translate) => string,
  reason: string,
): string | undefined {
  let key: string | undefined;
  const spy: Translate = (captured) => {
    key ??= captured;
    return captured;
  };
  text(reasonError(reason), spy);
  return key;
}

/**
 * 质量与反馈两张清单的 MESSAGES 没有导出；这里从它们的源码读键，不复制一份码表
 * ——复制会产生第二份真相，新增码时守门扫不到。下限只用来挡住「正则悄悄匹配不到」，
 * 正常增删码不受影响。
 */
function messageCodes(relativePath: string, minimum: number): string[] {
  const source = fs.readFileSync(
    path.join(clientDirectory, relativePath),
    'utf8',
  );
  const block = source.match(
    /const MESSAGES\s*:[^=]*?=\s*\{([\s\S]*?)\n\};/u,
  )?.[1];
  if (block === undefined) {
    throw new Error(`规则码清单登记处：读不到 ${relativePath} 的 MESSAGES`);
  }
  const codes = [...block.matchAll(/^\s*([A-Z][A-Z0-9_]*)\s*:/gmu)].map(
    (match) => match[1],
  );
  if (codes.length < minimum) {
    throw new Error(
      `规则码清单登记处：${relativePath} 只读到 ${codes.length} 个码（期望至少 ${minimum}）`,
    );
  }
  return codes;
}

function list(
  name: string,
  codes: readonly string[],
  text: (error: unknown, t: Translate) => string,
): RuleCodeList {
  // 用清单自己的回退路径当标尺：一旦取词条函数不再认得码、退回通用提示，
  // key 会和这个标尺相同，守门立刻红，而不是默默跳过整张清单。
  const fallbackKey = capturedKey(text, '__RULE_CODE_GUARD_UNKNOWN__');
  return {
    name,
    codes,
    keyOf: (code) => {
      const key = capturedKey(text, code);
      if (key === undefined || key === fallbackKey) {
        throw new Error(
          `${name}: 取词条函数没认出规则码 ${code}（回退到 ${fallbackKey ?? '无词条'}）`,
        );
      }
      return key;
    },
  };
}

/** 新增规则码清单要挂到这里。 */
export const ruleCodeLists: readonly RuleCodeList[] = [
  list(
    '报工 WORK_REPORT_RULE_REASONS · workReports.errors.*',
    WORK_REPORT_RULE_REASONS,
    workReportErrorText,
  ),
  list(
    '质量 ticket-errors.ts MESSAGES · quality.ticketErrors.*',
    messageCodes('pages/quality/ticket-errors.ts', 10),
    ticketErrorText,
  ),
  list(
    '反馈 reasons.ts MESSAGES · feedbacks.errors.*',
    messageCodes('pages/feedbacks/reasons.ts', 15),
    feedbackErrorText,
  ),
  list(
    '缺料 SHORTAGE_RULES · materialShortages.rules.*',
    Object.keys(SHORTAGE_RULES),
    ruleText,
  ),
];
